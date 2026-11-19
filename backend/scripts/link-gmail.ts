// Links your Gmail (read-only) to the backend. Run once, and again only if access stops working
// (for example after a Google password change).
//
//   npx tsx scripts/link-gmail.ts <OAuth "Desktop app" client JSON> <personal|work> <email>
//
// Opens Google's consent page, receives the code on a loopback port, and stores the OAuth client and the
// refresh token in Secret Manager (project ichaka-companion). Nothing secret is printed or written to disk.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const PROJECT = "ichaka-companion";
const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const RUNTIME_SA = "companion-api@ichaka-companion.iam.gserviceaccount.com";
const [file, account, LOGIN_HINT] = process.argv.slice(2);
if (!file || !account || !["personal", "work"].includes(account) || !LOGIN_HINT) throw new Error("usage: link-gmail.ts <client_secret_....json> <personal|work> <email>");
const TOKEN_SECRET = `gmail-token-${account}`;
const raw = JSON.parse(readFileSync(file, "utf8"));
const c = raw.installed ?? raw.web;
if (!c?.client_id || !c?.client_secret) throw new Error("not an OAuth client JSON (expected an 'installed' Desktop app client)");

const gcloud = (args: string[], input?: string) =>
  execFileSync("gcloud", [...args, "--project", PROJECT, "--quiet"], { input, stdio: ["pipe", "pipe", "pipe"] }).toString();

function putSecret(name: string, value: string) {
  try {
    gcloud(["secrets", "describe", name]);
  } catch {
    gcloud(["secrets", "create", name, "--replication-policy", "automatic"]);
    gcloud(["secrets", "add-iam-policy-binding", name, "--member", `serviceAccount:${RUNTIME_SA}`, "--role", "roles/secretmanager.secretAccessor"]);
  }
  gcloud(["secrets", "versions", "add", name, "--data-file=-"], value);
}

const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(16).toString("hex");
let port = 0;
let finished = false;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/callback") { res.writeHead(404); return res.end(); }
  if (finished) { res.writeHead(200, { "content-type": "text/plain" }); return res.end("Already handled. You can close this tab."); }
  finished = true;
  const done = (msg: string) => { res.writeHead(200, { "content-type": "text/plain" }); res.end(msg); setTimeout(() => server.close(), 2000); };
  if (url.searchParams.get("state") !== state) return done("State mismatch. Run the script again.");
  const code = url.searchParams.get("code");
  if (!code) return done(`Google returned: ${url.searchParams.get("error") ?? "no code"}`);
  const redirect = `http://127.0.0.1:${port}/callback`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }),
  });
  const tok = (await r.json()) as { refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!tok.refresh_token) return done(`No refresh token: ${tok.error ?? ""} ${tok.error_description ?? ""}`);
  if (!tok.scope?.includes(SCOPE)) return done("Gmail read access was not granted. Run again and tick the Gmail box.");
  putSecret("gmail-oauth-client", JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret }));
  // Check the token belongs to the inbox we meant to link.
  const at = (await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: tok.refresh_token, grant_type: "refresh_token" }) })).json()) as { access_token?: string };
  const profile = (await (await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${at.access_token}` } })).json()) as { emailAddress?: string };
  if (profile.emailAddress?.toLowerCase() !== LOGIN_HINT.toLowerCase()) return done(`You signed in as ${profile.emailAddress}, not ${LOGIN_HINT}. Run again and pick ${LOGIN_HINT}.`);
  putSecret("gmail-oauth-client", JSON.stringify({ client_id: c.client_id, client_secret: c.client_secret }));
  putSecret(TOKEN_SECRET, tok.refresh_token);
  console.log(`Gmail linked: ${account} = ${profile.emailAddress}. Stored ${TOKEN_SECRET} in Secret Manager.`);
  done(`Gmail linked (${account}: ${profile.emailAddress}). You can close this tab.`);
});

server.listen(0, "127.0.0.1", () => {
  port = (server.address() as AddressInfo).port;
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id: c.client_id, redirect_uri: `http://127.0.0.1:${port}/callback`, response_type: "code", scope: SCOPE,
    access_type: "offline", prompt: "consent", code_challenge: challenge, code_challenge_method: "S256", state, login_hint: LOGIN_HINT,
  }).toString();
  console.log("Open this link and allow read-only Gmail access:\n\n" + auth.toString() + "\n");
  try { execFileSync("xdg-open", [auth.toString()], { stdio: "ignore" }); } catch { /* open it manually */ }
});
