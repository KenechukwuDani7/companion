import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { WebSocket } from "ws";
import { AuthError } from "./auth.js";
import { buildServer } from "./server.js";
import { seededRepo, TZ, UID } from "./test/fixtures.js";

const repo = seededRepo();
const turns: any[] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  server = buildServer({
    verify: async (token) => {
      if (!token) throw new AuthError("missing token");
      if (token === "owner") return UID;
      throw new AuthError("not allowed", 403);
    },
    repo,
    chatClient: { send: async () => turns.shift() } as any,
    sonicClient: {} as any,
    chatModelId: "m", sonicModelId: "s", voiceId: "matthew", timeZone: TZ,
    log: () => undefined,
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const post = (path: string, body: unknown, token = "owner") =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

describe("server", () => {
  it("health check needs no auth", async () => {
    const r = await fetch(`${base}/health`);
    expect(r.status).toBe(200);
  });

  it("rejects missing and wrong tokens", async () => {
    expect((await fetch(`${base}/v1/proposals`)).status).toBe(401);
    expect((await fetch(`${base}/v1/proposals`, { headers: { authorization: "Bearer stranger" } })).status).toBe(403);
  });

  it("validates the chat body", async () => {
    const r = await post("/v1/chat", { messages: [] });
    expect(r.status).toBe(400);
  });

  it("runs chat, then applies the proposal through the API", async () => {
    turns.push(
      { stopReason: "tool_use", usage: {}, output: { message: { role: "assistant", content: [{ toolUse: { toolUseId: "a", name: "update_goal", input: { goal_name: "Gym", sessions_per_week: 5 } } }] } } },
      { stopReason: "end_turn", usage: {}, output: { message: { role: "assistant", content: [{ text: "Ready to approve." }] } } },
    );
    const chat = await post("/v1/chat", { messages: [{ role: "user", text: "Gym 5 times a week" }] });
    expect(chat.status).toBe(200);
    const body = (await chat.json()) as any;
    expect(body.reply).toBe("Ready to approve.");
    const id = body.proposals[0].id;

    const pending = (await (await fetch(`${base}/v1/proposals?status=pending`, { headers: { authorization: "Bearer owner" } })).json()) as any;
    expect(pending.proposals.map((p: any) => p.id)).toContain(id);

    expect((await post(`/v1/proposals/${id}/apply`, {})).status).toBe(200);
    expect((await post(`/v1/proposals/${id}/apply`, {})).status).toBe(409);
    expect((await repo.listGoals(UID)).find((g) => g.name === "Gym")?.sessionsPerWeek).toBe(5);
  });

  it("returns 404 for unknown routes and proposals", async () => {
    expect((await post("/v1/nope", {})).status).toBe(404);
    expect((await post("/v1/proposals/does-not-exist/apply", {})).status).toBe(404);
  });

  it("voice socket refuses a bad token", async () => {
    const ws = new WebSocket(base.replace("http", "ws") + "/v1/voice");
    const msgs: any[] = [];
    await new Promise<void>((resolve) => {
      ws.on("open", () => ws.send(JSON.stringify({ type: "start", token: "stranger" })));
      ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
      ws.on("close", () => resolve());
    });
    expect(msgs).toEqual([{ type: "error", message: "not allowed" }, { type: "closed", reason: "unauthorized" }]);
  });
});

describe("finance routes", () => {
  it("sync says Gmail isn't linked, summary defaults to today, tagging validates", async () => {
    expect((await post("/v1/finance/sync", {})).status).toBe(503);
    await repo.addTransactionsIfNew(UID, [{ id: "R1", date: "2026-11-20", direction: "out", amountKobo: 150_000, counterparty: "BOLT", source: "opay_email", createdAt: "x" }]);
    const s = (await (await fetch(`${base}/v1/finance/summary?from=2026-11-20`, { headers: { authorization: "Bearer owner" } })).json()) as any;
    expect(s).toMatchObject({ spent: "₦1,500", opay_last_synced: null });
    expect((await post("/v1/finance/transactions/R1/category", { category: "salary" })).status).toBe(400);
    expect((await post("/v1/finance/transactions/R1/category", { category: "transport" })).status).toBe(200);
    expect((await repo.getTransaction(UID, "R1"))?.category).toBe("transport");
    expect((await post("/v1/finance/transactions/NOPE/category", { category: "food" })).status).toBe(404);
  });
});

describe("internal routes", () => {
  it("are off unless configured", async () => {
    expect((await post("/internal/daily", {})).status).toBe(404);
  });
});

describe("internal routes when configured", () => {
  it("check the token, always acknowledge pushes, and run daily", async () => {
    const seen: unknown[] = [];
    const s2 = buildServer({
      verify: async () => UID, repo, chatClient: {} as any, sonicClient: {} as any, chatModelId: "m", sonicModelId: "s", voiceId: "v", timeZone: TZ, log: () => undefined,
      internal: {
        verify: async (auth, path) => { if (auth !== `Bearer good:${path}`) throw new AuthError("invalid token"); },
        push: { onNotification: async (d: unknown) => { seen.push(d); throw new Error("gmail down"); }, daily: async () => ({ ok: 1 }) } as any,
      },
    });
    await new Promise<void>((r) => s2.listen(0, r));
    const b = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const call = (p: string, token: string, body: unknown = {}) => fetch(b + p, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    expect((await call("/internal/gmail-push", "good:/internal/daily")).status).toBe(401); // token for another URL
    const data = Buffer.from(JSON.stringify({ emailAddress: "me@x.com", historyId: 7 })).toString("base64");
    expect((await call("/internal/gmail-push", "good:/internal/gmail-push", { message: { data } })).status).toBe(204);
    expect(seen).toEqual([{ emailAddress: "me@x.com", historyId: 7 }]);
    expect(await (await call("/internal/daily", "good:/internal/daily")).json()).toEqual({ ok: 1 });
    await new Promise<void>((r) => s2.close(() => r()));
  });
});
