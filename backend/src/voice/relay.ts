/**
 * Phone <-> server <-> Sonic voice relay over one WebSocket.
 *
 * Protocol (phone side):
 *   1. Open wss://<host>/v1/voice and send, within 10 s:
 *        {"type":"start","token":"<Firebase ID token>"}
 *   2. Wait for {"type":"ready"}.
 *   3. Send microphone audio as binary frames: 16 kHz mono PCM16 little-endian, any chunk size
 *      (20–100 ms works well). Stop sending when the talk button is released; the server fills
 *      gaps with silence so Sonic can detect the end of the turn.
 *      Optional: {"type":"text","text":"..."} for a typed turn, {"type":"stop"} to end.
 *   Server sends:
 *      binary frames: Sonic's voice, 24 kHz mono PCM16 little-endian
 *      {"type":"ready"}
 *      {"type":"transcript","role":"USER"|"ASSISTANT","text":"...","final":bool}
 *      {"type":"interrupted"}                 stop playback now, the user spoke over the reply
 *      {"type":"thinking"}                    Ichaka is working out the answer (the chat model runs, a few seconds)
 *      {"type":"proposal","proposal":{...}}   show an Apply card
 *      {"type":"tool","name":"...","ok":bool}
 *      {"type":"turn_end"}
 *      {"type":"error","message":"..."}
 *      {"type":"closed","reason":"idle"|"max_duration"|"stopped"|"unauthorized"|"no_start"|"sonic_closed"|"client_gone"}
 *
 * Sessions close after IDLE_MS without speech in either direction (silence is billed), and before
 * Sonic's 8-minute connection limit. The phone reconnects on the next press of the talk button.
 */
import type { RawData, WebSocket } from "ws";
import type { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import type { Proposal, Repo } from "../data/types.js";
import { AuthError, type Verifier } from "../auth.js";
import type { ToolContext } from "../tools/registry.js";
import type { Meter } from "../lib/usage.js";
import { INPUT_SAMPLE_RATE, SonicSession } from "./sonic.js";
import { runThink, THINK_TOOL, VoiceHistory, voicePrompt } from "./think.js";

export const START_TIMEOUT_MS = 10_000;
export const IDLE_MS = 30_000;
export const MAX_SESSION_MS = 7.5 * 60_000;
const TICK_MS = 100;
const SILENCE = Buffer.alloc((INPUT_SAMPLE_RATE * TICK_MS) / 1000 * 2);
const MAX_AUDIO_FRAME = 64 * 1024;

export interface RelayDeps {
  verify: Verifier;
  repo: Repo;
  sonicClient: BedrockRuntimeClient;
  /** The chat model answers Sonic's think tool. */
  chatClient: Pick<BedrockRuntimeClient, "send">;
  chatModelId: string;
  webSearch?: ToolContext["webSearch"];
  jobber?: ToolContext["jobber"];
  meter?: Meter;
  timeZone: string;
  voiceId: string;
  modelId: string;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  readMail?: ToolContext["readMail"];
}

/** RMS of 16-bit PCM above a quiet-room level: someone is talking, not just an open mic. */
export function isSpeech(pcm: Buffer, threshold = 500): boolean {
  let sum = 0;
  const n = Math.floor(pcm.length / 2);
  if (!n) return false;
  for (let i = 0; i < n; i++) { const v = pcm.readInt16LE(i * 2); sum += v * v; }
  return Math.sqrt(sum / n) > threshold;
}

export function handleVoiceSocket(ws: WebSocket, deps: RelayDeps): void {
  let session: SonicSession | undefined;
  const openedAt = Date.now();
  let sonicUsage: unknown;
  const history = new VoiceHistory();
  let starting = false;
  let closed = false;
  let lastPhoneAudio = 0;
  let lastActivity = Date.now();
  let ticker: NodeJS.Timeout | undefined;
  let maxTimer: NodeJS.Timeout | undefined;

  const send = (msg: Record<string, unknown>) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const finish = async (reason: string) => {
    if (closed) return;
    closed = true;
    clearTimeout(startTimer);
    clearInterval(ticker);
    clearTimeout(maxTimer);
    send({ type: "closed", reason });
    await session?.close().catch(() => undefined);
    if (ws.readyState === ws.OPEN) ws.close(1000, reason);
    deps.log("voice session closed", { reason, seconds: Math.round((Date.now() - openedAt) / 1000), ...(sonicUsage ? { sonic_usage: sonicUsage } : {}) });
  };

  const startTimer = setTimeout(() => void finish("no_start"), START_TIMEOUT_MS);

  const start = async (token: string | undefined, page: string | undefined) => {
    clearTimeout(startTimer);
    let uid: string;
    try {
      uid = await deps.verify(token);
    } catch (err) {
      send({ type: "error", message: err instanceof AuthError ? err.message : "auth failed" });
      return finish("unauthorized");
    }
    const ctx: Omit<ToolContext, "onProposal" | "source"> = { uid, repo: deps.repo, timeZone: deps.timeZone, readMail: deps.readMail, webSearch: deps.webSearch, jobber: deps.jobber };
    session = new SonicSession({
      client: deps.sonicClient,
      modelId: deps.modelId,
      voiceId: deps.voiceId,
      systemPrompt: voicePrompt({ timeZone: deps.timeZone, page }),
      tools: [THINK_TOOL],
      runTool: async (name, input) => {
        if (name !== THINK_TOOL.name) return { error: `unknown tool ${name}` };
        lastActivity = Date.now();
        return runThink(input, {
          client: deps.chatClient, modelId: deps.chatModelId, ctx, history, page, log: deps.log, meter: deps.meter,
          onProposal: (proposal: Proposal) => send({ type: "proposal", proposal }),
        });
      },
      onEvent: (e) => {
        switch (e.type) {
          case "audio":
            lastActivity = Date.now();
            if (ws.readyState === ws.OPEN) ws.send(e.pcm, { binary: true });
            break;
          case "transcript":
            if (e.role === "USER" || e.stage === "FINAL") {
              lastActivity = Date.now();
              history.add(e.role === "USER" ? "user" : "assistant", e.text);
              send({ type: "transcript", role: e.role, text: e.text, final: e.role === "USER" || e.stage === "FINAL" });
            }
            break;
          case "interrupted":
            send({ type: "interrupted" });
            break;
          case "tool_call":
            lastActivity = Date.now();
            send({ type: "thinking" });
            break;
          case "tool_result": {
            const ok = !(e.result && typeof e.result === "object" && "error" in e.result);
            send({ type: "tool", name: e.name, ok });
            break;
          }
          case "turn_end":
            send({ type: "turn_end" });
            break;
          case "error":
            deps.log("sonic error", { severity: "ERROR", detail: e.message });
            send({ type: "error", message: "voice service error" });
            break;
          case "closed":
            void finish("sonic_closed");
            break;
          case "usage":
            sonicUsage = e.usage;
            break;
        }
      },
    });
    try {
      await session.start();
    } catch (err) {
      deps.log("sonic start failed", { severity: "ERROR", detail: err instanceof Error ? err.message : String(err) });
      send({ type: "error", message: "could not start voice" });
      return finish("error");
    }
    lastActivity = Date.now();
    // Sonic needs a continuous audio stream. Fill gaps with silence while the talk button is up.
    ticker = setInterval(() => {
      if (Date.now() - lastPhoneAudio > TICK_MS * 1.5) session?.sendAudio(SILENCE);
      if (Date.now() - lastActivity > IDLE_MS) void finish("idle");
    }, TICK_MS);
    maxTimer = setTimeout(() => void finish("max_duration"), MAX_SESSION_MS);
    send({ type: "ready" });
    deps.log("voice session started");
  };

  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (closed) return;
    if (isBinary) {
      if (!session) return;
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (buf.length === 0 || buf.length > MAX_AUDIO_FRAME || buf.length % 2 !== 0) return;
      lastPhoneAudio = Date.now();
      // Only real speech keeps the session open; a quiet open mic still times out after IDLE_MS (silence is billed).
      if (isSpeech(buf)) lastActivity = Date.now();
      session.sendAudio(buf);
      return;
    }
    let msg: { type?: string; token?: string; text?: string; context?: unknown };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return send({ type: "error", message: "bad message" });
    }
    if (msg.type === "start" && !session && !starting) {
      starting = true;
      const page = typeof msg.context === "string" && /^[A-Za-z0-9 _-]{1,60}$/.test(msg.context) ? msg.context : undefined;
      void start(msg.token, page);
    } else if (msg.type === "text" && session && typeof msg.text === "string" && msg.text.trim()) {
      lastActivity = Date.now();
      history.add("user", msg.text.slice(0, 2000)); // Sonic doesn't transcribe typed turns
      session.sendText(msg.text.slice(0, 2000));
    } else if (msg.type === "stop") {
      void finish("stopped");
    }
  });

  ws.on("close", () => void finish("client_gone"));
  ws.on("error", () => void finish("client_gone"));
}
