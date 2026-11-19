import { describe, expect, it } from "vitest";
import type { ConverseCommand, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { NOW, seededRepo, TZ, UID } from "../test/fixtures.js";
import { chat, MAX_STEPS, NO_CARD_REPLY } from "./chat.js";
import { stripReasoning } from "./prompt.js";

/** Fake Bedrock client that replays scripted model turns and records what it was sent. */
function fakeClient(turns: Partial<ConverseCommandOutput>[]) {
  const sent: ConverseCommand["input"][] = [];
  return {
    sent,
    async send(cmd: ConverseCommand) {
      sent.push(structuredClone(cmd.input));
      const t = turns.shift();
      if (!t) throw new Error("no scripted turn left");
      return { usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, ...t } as ConverseCommandOutput;
    },
  } as any;
}

const toolTurn = (name: string, input: unknown, id = "t1"): Partial<ConverseCommandOutput> => ({
  stopReason: "tool_use",
  output: { message: { role: "assistant", content: [{ toolUse: { toolUseId: id, name, input: input as any } }] } },
});
const textTurn = (text: string): Partial<ConverseCommandOutput> => ({
  stopReason: "end_turn",
  output: { message: { role: "assistant", content: [{ text }] } },
});

describe("chat tool loop", () => {
  it("reads data through a tool and answers", async () => {
    const client = fakeClient([toolTurn("get_meals", { date: "2026-11-10" }), textTurn("You ate 2,041 kcal on 10 November.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "Calories on 10 Nov?" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(r.reply).toBe("You ate 2,041 kcal on 10 November.");
    expect(r.toolCalls).toEqual([{ name: "get_meals", input: { date: "2026-11-10" }, ok: true }]);
    expect(r.usage).toEqual({ inputTokens: 200, outputTokens: 20 });
    // the tool result went back to the model
    const second = client.sent[1].messages;
    expect(second.at(-1).content[0].toolResult.content[0].json.total_kcal).toBe(2041);
  });

  it("returns proposals from write tools and never applies them", async () => {
    const repo = seededRepo();
    const client = fakeClient([toolTurn("move_block", { day: "Wed", block: "Gym", new_start: "18:00" }), textTurn("Ready for you to approve.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "Move Wednesday gym to 6pm" }], ctx: { uid: UID, repo, timeZone: TZ, now: NOW } });
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({ tool: "move_block", status: "pending", source: "chat" });
    expect((await repo.getTimetable(UID)).Wed![0]!.start).toBe("07:00");
  });

  it("sends tool errors back with status error", async () => {
    const client = fakeClient([toolTurn("get_meals", { date: "last blursday" }), textTurn("Which date?")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "meals yesterday" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(r.toolCalls[0]!.ok).toBe(false);
    expect(client.sent[1].messages.at(-1).content[0].toolResult.status).toBe("error");
  });

  it("puts today's date in the system prompt", async () => {
    const client = fakeClient([textTurn("Hi")]);
    await chat({ client, modelId: "m", history: [{ role: "user", text: "hi" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(client.sent[0].system[0].text).toContain("Today is Sunday 2026-11-15");
  });

  it("corrects a reply that mentions Apply when no write tool ran", async () => {
    const repo = seededRepo();
    const client = fakeClient([
      textTurn("Here are the proposed changes. Tap Apply to save."),
      toolTurn("move_block", { day: "Wed", block: "Gym", new_start: "18:00" }),
      textTurn("Ready for you to approve."),
    ]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "Move Wednesday gym to 6pm" }], ctx: { uid: UID, repo, timeZone: TZ, now: NOW } });
    expect(client.sent[1].messages.at(-1).content[0].text).toMatch(/^\[app check\]/);
    expect(r.proposals).toHaveLength(1);
    expect(r.reply).toBe("Ready for you to approve.");
  });

  it("corrects only once, then says honestly that nothing was set up", async () => {
    const client = fakeClient([textTurn("Tap Apply."), textTurn("Tap Apply.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "do it" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(client.sent).toHaveLength(2);
    expect(r.reply).toBe(NO_CARD_REPLY);
  });

  it("stops after too many tool steps", async () => {
    const loops = Array.from({ length: MAX_STEPS }, (_, i) => toolTurn("get_goals", {}, `t${i}`));
    const r = await chat({ client: fakeClient(loops), modelId: "m", history: [{ role: "user", text: "loop" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(r.steps).toBe(MAX_STEPS);
    expect(r.reply).toMatch(/too many steps/);
  });

  it("rejects history that doesn't end with the user", async () => {
    await expect(chat({ client: fakeClient([]), modelId: "m", history: [{ role: "assistant", text: "hi" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ } }))
      .rejects.toThrow(/end with a user message/);
  });
});

describe("stripReasoning", () => {
  it("removes reasoning blocks some models put in the reply", () => {
    expect(stripReasoning("<reasoning>maths...</reasoning>You are behind.")).toBe("You are behind.");
    expect(stripReasoning("<think>a</think>\nAnswer")).toBe("Answer");
    expect(stripReasoning("plain")).toBe("plain");
  });
});

describe("no-card guard wording", () => {
  it("also catches 'Propose logging...' with no tool call", async () => {
    const client = fakeClient([textTurn("Propose logging lunch: eba, 900 kcal."), toolTurn("log_meal", { slot: "lunch", food: "eba", kcal: 900 }), textTurn("Ready to approve.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "Log lunch: eba, 900 kcal" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(r.proposals).toHaveLength(1);
  });
});

describe("claims-done guard", () => {
  const meal = { slot: "snack", food: "chin chin", kcal: 250 };
  it("asks once for a rewording when cards exist but the reply says it's done", async () => {
    const client = fakeClient([toolTurn("log_meal", meal), textTurn("I've logged chin chin. Tap Apply to save it."), textTurn("Your chin chin snack is ready to approve.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "log a snack: chin chin, 250 cals" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(client.sent[2].messages.at(-1).content[0].text).toMatch(/^\[app check\] Nothing has been saved/);
    expect(r.reply).toBe("Your chin chin snack is ready to approve.");
    expect(r.proposals).toHaveLength(1);
  });

  it("falls back to card text if the rewording still claims done or calls a tool", async () => {
    const still = fakeClient([toolTurn("log_meal", meal), textTurn("The snack is logged."), textTurn("Done! It is logged.")]);
    const a = await chat({ client: still, modelId: "m", history: [{ role: "user", text: "log it" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(a.reply).toBe("Ready to approve: Log snack on 2026-11-15: chin chin, 250 kcal. Tap Apply to save.");
    const repo = seededRepo();
    const tooly = fakeClient([toolTurn("log_meal", meal), textTurn("I've logged it."), toolTurn("log_meal", meal, "t2")]);
    const b = await chat({ client: tooly, modelId: "m", history: [{ role: "user", text: "log it" }], ctx: { uid: UID, repo, timeZone: TZ, now: NOW } });
    expect(b.proposals).toHaveLength(1);
    expect(await repo.listProposals(UID, "pending")).toHaveLength(1); // no duplicate card
  });

  it("leaves honest replies alone", async () => {
    const client = fakeClient([toolTurn("log_meal", meal), textTurn("Your snack has been proposed. Tap Apply to save it.")]);
    const r = await chat({ client, modelId: "m", history: [{ role: "user", text: "log it" }], ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(client.sent).toHaveLength(2);
    expect(r.reply).toBe("Your snack has been proposed. Tap Apply to save it.");
  });
});

describe("CLAIMS_DONE", () => {
  it("matches false completion claims only", async () => {
    const { CLAIMS_DONE } = await import("./prompt.js");
    for (const t of ["I've logged chin chin", "The snack is logged and ready", "Your gym is now scheduled for 18:00", "Done! Two changes", "has been moved", "Chin chin snack logged and ready to approve.", "Log snack for today added. Ready", "Wed gym moved to 18:00. Tap Apply", "Gym moved from 07:00 to 18:00", "Data science course bumped to 7 hrs"]) expect(CLAIMS_DONE.test(t), t).toBe(true);
    for (const t of ["has been proposed", "ready to approve", "will be logged when you tap Apply", "has been prepared", "Tap Apply and it will be logged.", "Proposed to log a snack.", "It will be moved to 18:00 when you tap Apply."]) expect(CLAIMS_DONE.test(t), t).toBe(false);
  });
});

describe("assistant name", () => {
  it("is Ichaka in both modes", async () => {
    const { systemPrompt } = await import("./prompt.js");
    for (const mode of ["chat", "voice"] as const) expect(systemPrompt({ timeZone: TZ, mode, now: NOW })).toContain("Your name is Ichaka.");
  });
});

describe("page context", () => {
  it("tells the model which page is open", async () => {
    const client = fakeClient([textTurn("ok")]);
    await chat({ client, modelId: "m", history: [{ role: "user", text: "the 3k one was transport" }], page: "Money", ctx: { uid: UID, repo: seededRepo(), timeZone: TZ, now: NOW } });
    expect(client.sent[0].system[0].text).toContain("looking at the Money page");
  });
});
