/**
 * Turns a timetable document (the DevCareer curriculum PDF, or pasted text) into dated items.
 * The chat model reads the document; code then checks every item (real date, weekday matches,
 * time format) and drops anything it can't verify. Nothing is saved here.
 */
import { ConverseCommand, type BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { z } from "zod";
import type { ScheduleItem } from "../data/types.js";
import { isIsoDate } from "../lib/time.js";
import { stripReasoning } from "../assistant/prompt.js";

export const DEFAULT_TIME = "09:00";
const MAX_DOC_CHARS = 60_000;

const PROMPT = (doc: string, today: string, defaultTime: string) => `You turn a timetable or curriculum document into a list of dated items.
Today is ${today}. Use the year the document states; if none, assume the dates are on or after today.

Rules:
- Only include items that are in the document, on dates the document gives (exact dates, or a weekday inside a dated week such as "Monday" in "November 16-20"). Never invent sessions for weeks or days the document doesn't cover, and never fill gaps.
- kind: "session" for regular class days, "event" for one-off workshops, huddles and check-ins, "deadline" for things the owner must do by a date (submit a brief, confirm a speaker). For "By <date>" items use that date.
- title: short, e.g. "Concept Day (Learn)", "Practical Day (Build)", "Free Tools & Resources (Explore)", "Capstone workshop", "Submit November event brief".
- detail: the topic and what is covered, in one or two short sentences taken from the document. Include speaker or duration if given.
- time: HH:MM 24h only if the document states a time for that item; otherwise leave it out.
- tentative: true if the document says proposed, tentative, optional, or subject to confirmation for that item.
- weekday: the weekday the document gives for that date, if it gives one (Monday..Sunday), else leave it out.
- If the same date has a session and a separate event, list both.

Reply with ONLY JSON: {"items":[{"date":"YYYY-MM-DD","weekday":"Monday","time":"HH:MM","kind":"session","title":"...","detail":"...","tentative":false}]}

Document:
"""
${doc.slice(0, MAX_DOC_CHARS)}
"""
(Times not given in the document will be set to ${defaultTime}.)`;

const Raw = z.object({
  items: z.array(z.object({
    date: z.string(),
    weekday: z.string().optional(),
    time: z.string().optional(),
    kind: z.enum(["session", "event", "deadline"]),
    title: z.string().min(1).max(120),
    detail: z.string().max(600).optional(),
    tentative: z.boolean().optional(),
  })).max(400),
});

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export interface Extracted {
  items: ScheduleItem[];
  /** Items the model gave that failed a check, with the reason; shown so nothing disappears silently. */
  dropped: { date: string; title: string; reason: string }[];
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item";

/** Checks the model's items; pure, so it can be tested without a model. */
export function checkItems(raw: unknown, source: string, defaultTime = DEFAULT_TIME): Extracted {
  const r = Raw.safeParse(raw);
  if (!r.success) throw new Error("the timetable reader gave an unreadable answer");
  const items: ScheduleItem[] = [];
  const dropped: Extracted["dropped"] = [];
  const seen = new Set<string>();
  for (const it of r.data.items) {
    if (!isIsoDate(it.date)) { dropped.push({ date: it.date, title: it.title, reason: "not a real date" }); continue; }
    const actual = WEEKDAYS[new Date(`${it.date}T12:00:00Z`).getUTCDay()]!;
    if (it.weekday && !actual.startsWith(it.weekday.trim().toLowerCase().slice(0, 3))) {
      dropped.push({ date: it.date, title: it.title, reason: `the document says ${it.weekday}, but ${it.date} is a ${actual[0]!.toUpperCase()}${actual.slice(1)}` });
      continue;
    }
    const time = it.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(it.time) ? it.time : defaultTime;
    let id = `${it.date}-${slug(it.title)}`;
    for (let n = 2; seen.has(id); n++) id = `${it.date}-${slug(it.title)}-${n}`;
    seen.add(id);
    items.push({
      id, date: it.date, time, kind: it.kind, title: it.title.trim(), source,
      ...(it.detail?.trim() ? { detail: it.detail.trim() } : {}), ...(it.tentative ? { tentative: true } : {}),
    });
  }
  items.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  return { items, dropped };
}

export async function extractSchedule(opts: {
  client: Pick<BedrockRuntimeClient, "send">; modelId: string; text: string; today: string; source: string; defaultTime?: string;
}): Promise<Extracted & { usage: { inputTokens: number; outputTokens: number } }> {
  const r = await opts.client.send(new ConverseCommand({
    modelId: opts.modelId,
    messages: [{ role: "user", content: [{ text: PROMPT(opts.text, opts.today, opts.defaultTime ?? DEFAULT_TIME) }] }],
    // Kimi reasons at length before answering: a 7-page curriculum used ~13k output tokens (~50 s, ~$0.30).
    inferenceConfig: { maxTokens: 32_000 },
  }));
  const text = stripReasoning((r.output?.message?.content ?? []).map((c) => c.text ?? "").join(""));
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { throw new Error("the timetable reader gave an unreadable answer"); }
  return { ...checkItems(parsed, opts.source, opts.defaultTime), usage: { inputTokens: r.usage?.inputTokens ?? 0, outputTokens: r.usage?.outputTokens ?? 0 } };
}
