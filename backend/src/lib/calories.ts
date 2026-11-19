/**
 * Daily calorie target, worked out in code (never by the model).
 * Resting burn: Mifflin-St Jeor. With activity: standard multipliers. Deficit: the weight goal's pace
 * (planned pace, else the pace needed to hit the target date), 7,700 kcal per kg, capped at 1 kg a week.
 */
import type { Goal, Profile, WeighIn } from "../data/types.js";

const ACTIVITY: Record<NonNullable<Profile["activityLevel"]>, number> = {
  sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9,
};
export const ACTIVITY_LABEL: Record<NonNullable<Profile["activityLevel"]>, string> = {
  sedentary: "Mostly sitting", light: "Light (1-3 days a week)", moderate: "Moderate (3-5 days)", active: "Active (6-7 days)", very_active: "Very active (hard daily)",
};
const KCAL_PER_KG = 7700;
const MAX_PACE = 1;

export interface CalorieTarget {
  /** Missing inputs; when non-empty there is no target. */
  missing: string[];
  resting?: number;
  with_activity?: number;
  pace_kg_per_week?: number;
  daily_change?: number;
  target?: number;
  floor: number;
  floor_applied?: boolean;
  bmi?: number;
}

export function ageOn(dob: string, today: string): number {
  const [y, m, d] = dob.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

export function bmi(kg: number, heightCm: number): number {
  return Math.round((kg / (heightCm / 100) ** 2) * 10) / 10;
}

export function calorieTarget(opts: { profile: Profile | null; latest?: WeighIn; goal?: Goal; requiredPace?: number; today: string }): CalorieTarget {
  const p = opts.profile ?? {};
  const floor = p.sex === "female" ? 1200 : 1500;
  const missing = [
    ...(p.heightCm ? [] : ["height"]), ...(p.dateOfBirth ? [] : ["date of birth"]), ...(p.sex ? [] : ["sex"]),
    ...(p.activityLevel ? [] : ["activity level"]), ...(opts.latest ? [] : ["a weigh-in"]),
  ];
  const out: CalorieTarget = { missing, floor, ...(p.heightCm && opts.latest ? { bmi: bmi(opts.latest.kg, p.heightCm) } : {}) };
  if (missing.length) return out;
  const age = ageOn(p.dateOfBirth!, opts.today);
  const resting = Math.round(10 * opts.latest!.kg + 6.25 * p.heightCm! - 5 * age + (p.sex === "male" ? 5 : -161));
  const withActivity = Math.round(resting * ACTIVITY[p.activityLevel!]);
  const losing = opts.goal?.targetWeightKg !== undefined && opts.latest!.kg > opts.goal.targetWeightKg;
  const pace = losing ? Math.min(MAX_PACE, opts.goal?.paceKgPerWeek ?? opts.requiredPace ?? 0.5) : 0;
  const change = -Math.round((pace * KCAL_PER_KG) / 7 / 10) * 10;
  const raw = withActivity + change;
  return {
    ...out, resting, with_activity: withActivity, pace_kg_per_week: Math.round(pace * 100) / 100, daily_change: change,
    target: Math.max(floor, Math.round(raw / 10) * 10), floor_applied: raw < floor,
  };
}
