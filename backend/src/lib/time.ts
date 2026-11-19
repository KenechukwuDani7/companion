/** Date and time helpers. All "today" logic uses the user's timezone, not the server's. */

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** YYYY-MM-DD and weekday name for `now` in `timeZone`. */
export function todayIn(timeZone: string, now: Date = new Date()): { date: string; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "long" })
    .formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, weekday: get("weekday") };
}

/** Accepts "Wed", "wednesday", "WED" and returns "Wed", or undefined. */
export function normalizeWeekday(day: string): Weekday | undefined {
  const d = day.trim().slice(0, 3).toLowerCase();
  return WEEKDAYS.find((w) => w.toLowerCase() === d);
}

/** "18:00" or "6:00" -> minutes after midnight. Throws on bad input. */
export function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`bad time "${s}", expected HH:MM`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`bad time "${s}"`);
  return h * 60 + min;
}

export function formatHHMM(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Moves a block to a new start time and keeps its duration. */
export function shiftBlock(block: { start: string; end: string }, newStart: string): { start: string; end: string } {
  const start = parseHHMM(block.start);
  let duration = parseHHMM(block.end) - start;
  if (duration <= 0) duration += 1440; // block crosses midnight
  const ns = parseHHMM(newStart);
  return { start: formatHHMM(ns), end: formatHHMM(ns + duration) };
}

/** YYYY-MM-DD for a day that exists (rejects 2026-02-30, which Date.parse quietly rolls into March). */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

export const RELATIVE_DAYS = ["today", "yesterday", "tomorrow"] as const;

/** "today" | "yesterday" | "tomorrow" | YYYY-MM-DD -> YYYY-MM-DD in the user's timezone. */
export function resolveDate(d: string, timeZone: string, now: Date = new Date()): string {
  const offset = { today: 0, yesterday: -1, tomorrow: 1 }[d.trim().toLowerCase() as (typeof RELATIVE_DAYS)[number]];
  if (offset === undefined) return d;
  const today = todayIn(timeZone, now).date;
  return new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

export const PERIODS = ["this_week", "last_week", "this_month", "last_month"] as const;
export type Period = (typeof PERIODS)[number];

/** Calendar period -> inclusive {from, to}. Weeks run Monday to Sunday; current periods end today. */
export function resolvePeriod(p: Period, timeZone: string, now: Date = new Date()): { from: string; to: string } {
  const today = todayIn(timeZone, now).date;
  const day = (iso: string, add: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + add * 86_400_000).toISOString().slice(0, 10);
  const mondayOffset = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Mon=0 .. Sun=6
  const thisMonday = day(today, -mondayOffset);
  const firstOfMonth = `${today.slice(0, 8)}01`;
  switch (p) {
    case "this_week": return { from: thisMonday, to: today };
    case "last_week": return { from: day(thisMonday, -7), to: day(thisMonday, -1) };
    case "this_month": return { from: firstOfMonth, to: today };
    case "last_month": { const end = day(firstOfMonth, -1); return { from: `${end.slice(0, 8)}01`, to: end }; }
  }
}
