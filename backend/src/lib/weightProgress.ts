/**
 * Weight progress, worked out in code so the model never does the arithmetic.
 *
 * Pace is the least-squares slope through the weigh-ins in the window, which is less sensitive to
 * one heavy or light day than first-vs-last. "Required" pace is from the latest weigh-in to the target date.
 */
import type { Goal, WeighIn } from "../data/types.js";

const DAY_MS = 86_400_000;

export type ProgressStatus = "reached" | "ahead" | "on_track" | "behind" | "gaining" | "not_enough_data";

export interface WeightProgress {
  status: ProgressStatus;
  /** One plain sentence the assistant can read out as-is. */
  verdict: string;
  latest?: { date: string; kg: number };
  target?: { kg: number; date?: string };
  remaining_kg?: number;
  weeks_left?: number;
  actual_pace_kg_per_week?: number;
  required_pace_kg_per_week?: number;
  planned_pace_kg_per_week?: number;
  projected_date_at_current_pace?: string;
  projected_kg_at_target_date?: number;
  weighins_used: number;
  window: { from?: string; to?: string };
}

const round = (x: number, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const fromDay = (d: number) => new Date(Math.round(d) * DAY_MS).toISOString().slice(0, 10);

/** kg lost per week (positive = losing), least squares over (day, kg). */
export function lossPerWeek(w: WeighIn[]): number {
  const xs = w.map((x) => toDay(x.date));
  const ys = w.map((x) => x.kg);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i]! - mx) * (ys[i]! - my); den += (xs[i]! - mx) ** 2; }
  return den === 0 ? 0 : (-num / den) * 7;
}

export function weightProgress(weighins: WeighIn[], goal: Goal | undefined, today: string): WeightProgress {
  const w = [...weighins].sort((a, b) => a.date.localeCompare(b.date));
  const window = { from: w[0]?.date, to: w.at(-1)?.date };
  const latest = w.at(-1);
  if (!goal?.targetWeightKg) {
    return { status: "not_enough_data", verdict: "There is no weight target set.", weighins_used: w.length, window, ...(latest ? { latest } : {}) };
  }
  const target = { kg: goal.targetWeightKg, ...(goal.targetDate ? { date: goal.targetDate } : {}) };
  if (!latest) return { status: "not_enough_data", verdict: "There are no weigh-ins yet.", target, weighins_used: 0, window };

  const remaining = round(latest.kg - target.kg, 1);
  if (remaining <= 0) {
    return { status: "reached", verdict: `Target reached: ${latest.kg} kg against a target of ${target.kg} kg.`, latest, target, remaining_kg: 0, weighins_used: w.length, window };
  }
  const spanDays = toDay(latest.date) - toDay(w[0]!.date);
  if (w.length < 2 || spanDays < 13) {
    return { status: "not_enough_data", verdict: `Need at least two weigh-ins two weeks apart to judge the pace. ${remaining} kg to go.`, latest, target, remaining_kg: remaining, weighins_used: w.length, window };
  }

  const actual = round(lossPerWeek(w));
  const base: WeightProgress = {
    status: "on_track", verdict: "", latest, target, remaining_kg: remaining, actual_pace_kg_per_week: actual,
    ...(goal.paceKgPerWeek ? { planned_pace_kg_per_week: goal.paceKgPerWeek } : {}),
    weighins_used: w.length, window,
  };
  if (actual > 0) base.projected_date_at_current_pace = fromDay(toDay(latest.date) + (remaining / actual) * 7);

  if (actual <= 0) {
    return { ...base, status: "gaining", verdict: `Weight is flat or going up (${-actual} kg a week gained). ${remaining} kg to go.` };
  }
  if (!target.date) {
    return { ...base, verdict: `Losing ${actual} kg a week. ${remaining} kg to go; at this pace you reach ${target.kg} kg around ${base.projected_date_at_current_pace}.` };
  }

  const weeksLeft = round((toDay(target.date) - toDay(today)) / 7, 1);
  const weeksFromLatest = (toDay(target.date) - toDay(latest.date)) / 7;
  if (weeksLeft <= 0) {
    return { ...base, status: "behind", weeks_left: 0, verdict: `The target date ${target.date} has passed with ${remaining} kg still to go.` };
  }
  const required = round(remaining / weeksFromLatest);
  const projectedKg = round(latest.kg - actual * weeksFromLatest, 1);
  const ratio = actual / required;
  const status: ProgressStatus = ratio >= 1.1 ? "ahead" : ratio >= 0.9 ? "on_track" : "behind";
  const verdict =
    status === "behind"
      ? `Behind: losing ${actual} kg a week, but ${required} kg a week is needed to lose ${remaining} kg by ${target.date}. At this pace you reach ${target.kg} kg around ${base.projected_date_at_current_pace}.`
      : status === "ahead"
        ? `Ahead: losing ${actual} kg a week, more than the ${required} kg a week needed to lose ${remaining} kg by ${target.date}.`
        : `On track: losing ${actual} kg a week, close to the ${required} kg a week needed to lose ${remaining} kg by ${target.date}.`;
  return { ...base, status, verdict, weeks_left: weeksLeft, required_pace_kg_per_week: required, projected_kg_at_target_date: projectedKg };
}
