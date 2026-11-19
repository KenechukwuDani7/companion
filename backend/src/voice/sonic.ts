/**
 * One live Nova 2 Sonic session over Bedrock's bidirectional stream.
 *
 * Input: 16 kHz mono PCM16 audio from the phone, plus optional typed text.
 * Output: 24 kHz mono PCM16 audio, transcripts, barge-in signals, and tool calls
 * (run through `runTool`, results sent back to Sonic automatically).
 *
 * Event shapes follow the AWS Nova 2 Sonic speech-to-speech guide.
 */
import { randomUUID } from "node:crypto";
import {
  BedrockRuntimeClient,
  InvokeModelWithBidirectionalStreamCommand,
  type InvokeModelWithBidirectionalStreamInput,
} from "@aws-sdk/client-bedrock-runtime";
import { NodeHttp2Handler } from "@smithy/node-http-handler";
import type { AwsCredentialIdentityProvider } from "@aws-sdk/types";
import { AsyncQueue } from "../lib/asyncQueue.js";

export const SONIC_MODEL_ID = "amazon.nova-2-sonic-v1:0";
export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;

export interface SonicTool {
  name: string;
  description: string;
  /** JSON Schema object for the tool input. */
  inputSchema: Record<string, unknown>;
}

export type SonicEvent =
  | { type: "audio"; pcm: Buffer }
  | { type: "transcript"; role: "USER" | "ASSISTANT"; text: string; stage: "SPECULATIVE" | "FINAL" | "UNKNOWN" }
  | { type: "interrupted" }
  | { type: "tool_call"; name: string; input: unknown; toolUseId: string }
  | { type: "tool_result"; name: string; toolUseId: string; result: unknown }
  | { type: "turn_end" }
  | { type: "usage"; usage: unknown }
  | { type: "error"; message: string }
  | { type: "closed" };

export interface SonicSessionOptions {
  client: BedrockRuntimeClient;
  systemPrompt: string;
  tools: SonicTool[];
  runTool: (name: string, input: unknown) => Promise<unknown>;
  onEvent: (e: SonicEvent) => void;
  voiceId?: string;
  modelId?: string;
}

export function createSonicClient(region: string, credentials?: AwsCredentialIdentityProvider): BedrockRuntimeClient {
  return new BedrockRuntimeClient({
    region,
    credentials,
    requestHandler: new NodeHttp2Handler({
      requestTimeout: 300_000,
      sessionTimeout: 300_000,
      disableConcurrentStreams: false,
      maxConcurrentStreams: 10,
    }),
  });
}

type InputChunk = InvokeModelWithBidirectionalStreamInput;

export class SonicSession {
  private readonly input = new AsyncQueue<InputChunk>();
  private readonly promptName = randomUUID();
  private readonly audioContentName = randomUUID();
  private readonly encoder = new TextEncoder();
  private role: string | undefined;
  private stage: "SPECULATIVE" | "FINAL" | "UNKNOWN" = "UNKNOWN";
  private pendingTool: { name: string; toolUseId: string; input: unknown } | undefined;
  private closed = false;
  private done: Promise<void> | undefined;

  constructor(private readonly opts: SonicSessionOptions) {}

  /** Opens the stream, sends setup events and starts reading output. Resolves once the stream is open. */
  async start(): Promise<void> {
    const P = this.promptName;
    this.send({ sessionStart: { inferenceConfiguration: { maxTokens: 1024, topP: 0.9, temperature: 0.7 } } });
    this.send({
      promptStart: {
        promptName: P,
        textOutputConfiguration: { mediaType: "text/plain" },
        audioOutputConfiguration: {
          mediaType: "audio/lpcm", sampleRateHertz: OUTPUT_SAMPLE_RATE, sampleSizeBits: 16, channelCount: 1,
          voiceId: this.opts.voiceId ?? "matthew", encoding: "base64", audioType: "SPEECH",
        },
        toolUseOutputConfiguration: { mediaType: "application/json" },
        toolConfiguration: {
          tools: this.opts.tools.map((t) => ({
            toolSpec: { name: t.name, description: t.description, inputSchema: { json: JSON.stringify(t.inputSchema) } },
          })),
        },
      },
    });
    const sys = randomUUID();
    this.send({ contentStart: { promptName: P, contentName: sys, type: "TEXT", interactive: false, role: "SYSTEM", textInputConfiguration: { mediaType: "text/plain" } } });
    this.send({ textInput: { promptName: P, contentName: sys, content: this.opts.systemPrompt } });
    this.send({ contentEnd: { promptName: P, contentName: sys } });
    this.send({
      contentStart: {
        promptName: P, contentName: this.audioContentName, type: "AUDIO", interactive: true, role: "USER",
        audioInputConfiguration: { mediaType: "audio/lpcm", sampleRateHertz: INPUT_SAMPLE_RATE, sampleSizeBits: 16, channelCount: 1, audioType: "SPEECH", encoding: "base64" },
      },
    });

    const response = await this.opts.client.send(
      new InvokeModelWithBidirectionalStreamCommand({ modelId: this.opts.modelId ?? SONIC_MODEL_ID, body: this.input }),
    );
    this.done = this.readOutput(response.body);
  }

  /** 16 kHz mono PCM16 from the microphone. Send continuously while the mic is open, including silence. */
  sendAudio(pcm: Buffer): void {
    this.send({ audioInput: { promptName: this.promptName, contentName: this.audioContentName, content: pcm.toString("base64") } });
  }

  /** A typed user turn inside the voice conversation. */
  sendText(text: string): void {
    const name = randomUUID();
    const P = this.promptName;
    this.send({ contentStart: { promptName: P, contentName: name, type: "TEXT", interactive: true, role: "USER", textInputConfiguration: { mediaType: "text/plain" } } });
    this.send({ textInput: { promptName: P, contentName: name, content: text } });
    this.send({ contentEnd: { promptName: P, contentName: name } });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const P = this.promptName;
    this.send({ contentEnd: { promptName: P, contentName: this.audioContentName } }, true);
    this.send({ promptEnd: { promptName: P } }, true);
    this.send({ sessionEnd: {} }, true);
    this.input.close();
    await this.done?.catch(() => undefined);
  }

  private send(event: Record<string, unknown>, evenIfClosed = false): void {
    if ((this.closed && !evenIfClosed) || this.input.isClosed) return;
    this.input.push({ chunk: { bytes: this.encoder.encode(JSON.stringify({ event })) } });
  }

  private async readOutput(body: AsyncIterable<unknown> | undefined): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const part of body ?? []) {
        const p = part as Record<string, any>;
        const bytes: Uint8Array | undefined = p.chunk?.bytes;
        if (!bytes) {
          const errKey = Object.keys(p).find((k) => k.toLowerCase().includes("exception"));
          if (errKey) this.opts.onEvent({ type: "error", message: `${errKey}: ${p[errKey]?.message ?? ""}` });
          continue;
        }
        const event = JSON.parse(decoder.decode(bytes)).event ?? {};
        await this.handle(event);
      }
    } catch (err) {
      if (!this.closed) this.opts.onEvent({ type: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      this.input.close();
      this.opts.onEvent({ type: "closed" });
    }
  }

  private async handle(e: Record<string, any>): Promise<void> {
    if (e.contentStart) {
      this.role = e.contentStart.role;
      let stage: string | undefined;
      try { stage = JSON.parse(e.contentStart.additionalModelFields ?? "{}").generationStage; } catch { stage = undefined; }
      this.stage = stage === "SPECULATIVE" || stage === "FINAL" ? stage : "UNKNOWN";
    } else if (e.textOutput) {
      const text: string = e.textOutput.content ?? "";
      if (text.includes('"interrupted"') && text.includes("true")) {
        this.opts.onEvent({ type: "interrupted" });
      } else if (this.role === "USER" || this.role === "ASSISTANT") {
        this.opts.onEvent({ type: "transcript", role: this.role, text, stage: this.stage });
      }
    } else if (e.audioOutput) {
      this.opts.onEvent({ type: "audio", pcm: Buffer.from(e.audioOutput.content, "base64") });
    } else if (e.toolUse) {
      let input: unknown = {};
      try { input = JSON.parse(e.toolUse.content || "{}"); } catch { input = { _raw: e.toolUse.content }; }
      this.pendingTool = { name: e.toolUse.toolName, toolUseId: e.toolUse.toolUseId, input };
      this.opts.onEvent({ type: "tool_call", ...this.pendingTool });
    } else if (e.contentEnd) {
      if (e.contentEnd.type === "TOOL" && this.pendingTool) {
        const tool = this.pendingTool;
        this.pendingTool = undefined;
        await this.answerTool(tool);
      } else if (e.contentEnd.stopReason === "END_TURN") {
        this.opts.onEvent({ type: "turn_end" });
      }
    } else if (e.usageEvent) {
      this.opts.onEvent({ type: "usage", usage: e.usageEvent });
    }
  }

  private async answerTool(tool: { name: string; toolUseId: string; input: unknown }): Promise<void> {
    let result: unknown;
    try {
      result = await this.opts.runTool(tool.name, tool.input);
    } catch (err) {
      result = { error: err instanceof Error ? err.message : String(err) };
    }
    this.opts.onEvent({ type: "tool_result", name: tool.name, toolUseId: tool.toolUseId, result });
    const name = randomUUID();
    const P = this.promptName;
    this.send({
      contentStart: {
        promptName: P, contentName: name, interactive: false, type: "TOOL", role: "TOOL",
        toolResultInputConfiguration: { toolUseId: tool.toolUseId, type: "TEXT", textInputConfiguration: { mediaType: "text/plain" } },
      },
    });
    this.send({ toolResult: { promptName: P, contentName: name, content: JSON.stringify(result) } });
    this.send({ contentEnd: { promptName: P, contentName: name } });
  }
}
