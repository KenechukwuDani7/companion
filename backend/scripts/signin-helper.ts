// Local-only helper: Google sign-in page for getting the owner UID, then a live test of Cloud Run.
//   npx tsx scripts/signin-helper.ts        -> open http://localhost:5173 and sign in
//   curl -X POST http://127.0.0.1:5173/run-tests   -> runs the live tests with the signed-in token
// The ID token stays in this process's memory. Only the UID is written to disk.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { WebSocket } from "ws";

const API = process.env.API_URL ?? "https://companion-api-580966969970.us-east4.run.app";
const CONFIG = readFileSync(new URL("./firebase-web-config.json", import.meta.url), "utf8");
const UID_FILE = "/tmp/companion-owner-uid";
const LOG = "/tmp/companion-live-test.log";
const FB = "https://www.gstatic.com/firebasejs/13.4.0/";
let idToken: string | undefined;

const page = `<!doctype html><meta charset="utf-8"><title>Companion sign-in</title>
<body style="font:16px system-ui;max-width:600px;margin:60px auto">
<h2>Companion: sign in once</h2>
<button id="b" style="font-size:18px;padding:10px 18px">Sign in with Google</button>
<button id="r" style="font-size:14px;padding:8px 12px;margin-left:8px">Try redirect instead</button>
<p id="s">Loading sign-in…</p>
<script>
  // Plain script: runs even if the module below fails, and reports problems back to the helper.
  const report = (m) => { document.getElementById("s").textContent = m; fetch("/client-log", { method: "POST", body: String(m) }); };
  window.addEventListener("error", (e) => report("Page error: " + e.message));
  window.addEventListener("unhandledrejection", (e) => report("Page error: " + (e.reason && e.reason.message || e.reason)));
  document.getElementById("b").onclick = () => { if (!window.signIn) report("Sign-in code didn't load. Check that this browser can reach www.gstatic.com."); else window.signIn(false); };
  document.getElementById("r").onclick = () => window.signIn ? window.signIn(true) : report("Sign-in code didn't load.");
</script>
<script type="module">
import { initializeApp } from "${FB}firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult } from "${FB}firebase-auth.js";
const auth = getAuth(initializeApp(${CONFIG}));
const s = document.getElementById("s");
const done = async (user) => {
  const token = await user.getIdToken();
  await fetch("/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
  report("Signed in as " + user.email + ". UID " + user.uid + ". You can close this tab.");
};
window.signIn = async (redirect) => {
  s.textContent = redirect ? "Redirecting to Google…" : "Opening the Google window… (allow pop-ups if your browser asks)";
  try {
    if (redirect) return await signInWithRedirect(auth, new GoogleAuthProvider());
    await done((await signInWithPopup(auth, new GoogleAuthProvider())).user);
  } catch (e) { report("Sign-in failed: " + (e.code || "") + " " + e.message); }
};
getRedirectResult(auth).then((r) => r && done(r.user)).catch((e) => report("Redirect sign-in failed: " + (e.code || "") + " " + e.message));
s.textContent = "Ready. Click Sign in with Google.";
fetch("/client-log", { method: "POST", body: "page loaded, sign-in code ready" });
</script>`;

function uidOf(token: string): string {
  return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()).user_id;
}

function log(line: string) {
  console.log(line);
  appendFileSync(LOG, line + "\n");
}

async function api(path: string, body?: unknown) {
  const t0 = performance.now();
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${idToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, ms: Math.round(performance.now() - t0), json: (await r.json().catch(() => ({}))) as any };
}

async function voiceTest(wavPath: string): Promise<void> {
  const b = readFileSync(wavPath);
  const rate = b.readUInt32LE(24);
  const src = new Int16Array(b.buffer.slice(b.byteOffset + b.indexOf("data") + 8, b.byteOffset + b.length));
  const out = new Int16Array(Math.floor((src.length * 16000) / rate));
  for (let i = 0; i < out.length; i++) out[i] = src[Math.min(Math.round((i * rate) / 16000), src.length - 1)]!;
  const mic = Buffer.from(out.buffer);
  let tEnd = 0, tAudio = 0, bytes = 0;
  const t0 = performance.now();
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(API.replace("https", "wss") + "/v1/voice");
    const stopLater = () => setTimeout(() => ws.send(JSON.stringify({ type: "stop" })), 8000);
    ws.on("open", () => ws.send(JSON.stringify({ type: "start", token: idToken })));
    ws.on("message", async (d, bin) => {
      if (bin) { if (tEnd && !tAudio) tAudio = performance.now(); bytes += (d as Buffer).length; return; }
      const m = JSON.parse(d.toString());
      if (m.type === "ready") {
        log(`  voice ready after ${Math.round(performance.now() - t0)} ms`);
        for (let i = 0; i < mic.length; i += 3200) { ws.send(mic.subarray(i, i + 3200), { binary: true }); await new Promise((r) => setTimeout(r, 100)); }
        tEnd = performance.now();
      } else if (m.type === "transcript") log(`  ${m.role}: ${m.text}`);
      else if (m.type === "proposal") { log(`  APPLY CARD: ${m.proposal.summary}`); (globalThis as any).voiceProposal = m.proposal.id; }
      else if (m.type === "turn_end" && tAudio) stopLater();
      else log(`  ${JSON.stringify(m)}`);
    });
    ws.on("close", () => resolve());
    setTimeout(() => ws.terminate(), 60_000);
  });
  log(`  first reply audio ${tAudio ? ((tAudio - tEnd) / 1000).toFixed(2) : "none"} s after speech; ${(bytes / 48000).toFixed(1)} s of reply audio`);
}

async function runTests() {
  writeFileSync(LOG, `live test ${new Date().toISOString()} against ${API}\n`);
  const h = await fetch(API + "/health");
  log(`health: ${h.status}`);
  const g = await api("/v1/chat", { messages: [{ role: "user", text: "What are my goals?" }] });
  log(`chat read: HTTP ${g.status} ${g.ms} ms -> ${g.json.reply ?? g.json.error}`);
  const w = await api("/v1/chat", { messages: [{ role: "user", text: "log a snack: chin chin, 250 cals" }] });
  log(`chat write: HTTP ${w.status} ${w.ms} ms -> ${w.json.reply ?? w.json.error}`);
  for (const p of w.json.proposals ?? []) {
    log(`  card: ${p.summary}`);
    const d = await api(`/v1/proposals/${p.id}/dismiss`, {});
    log(`  dismissed (test only, nothing saved): HTTP ${d.status}`);
  }
  log("voice:");
  await voiceTest(new URL("./fixtures/log-lunch.wav", import.meta.url).pathname);
  const vid = (globalThis as any).voiceProposal;
  if (vid) log(`  dismissed voice card: HTTP ${(await api(`/v1/proposals/${vid}/dismiss`, {})).status}`);
  const left = await api("/v1/proposals?status=pending");
  log(`pending cards left: ${left.json.proposals?.length}`);
}

createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(page); }
  if (req.method === "POST" && req.url === "/token") {
    let s = ""; for await (const c of req) s += c;
    idToken = JSON.parse(s).token;
    writeFileSync(UID_FILE, uidOf(idToken!) + "\n");
    console.log("signed in, uid written to", UID_FILE);
    res.writeHead(200); return res.end("ok");
  }
  if (req.method === "POST" && req.url === "/client-log") {
    let m = ""; for await (const c of req) m += c;
    console.log("browser:", m.slice(0, 300));
    res.writeHead(204); return res.end();
  }
  if (req.method === "POST" && req.url === "/run-tests") {
    if (!idToken) { res.writeHead(409); return res.end("sign in first"); }
    await runTests().catch((e) => log(`test error: ${e.message}`));
    res.writeHead(200); return res.end(readFileSync(LOG));
  }
  res.writeHead(404); res.end();
}).listen(5173, "127.0.0.1", () => console.log("open http://localhost:5173"));
