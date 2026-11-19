/**
 * What the Move/Weight, Meals and Goals pages show, built in one place so the app and Ichaka's tools
 * always see the same numbers.
 */
import type { Repo } from "../data/types.js";
import { calorieTarget, ACTIVITY_LABEL, bmi } from "./calories.js";

/** BMI at the target weight; warns below 18.5 (underweight). */
function targetBmi(targetKg: number, heightCm: number) {
  const b = bmi(targetKg, heightCm);
  return { bmi_at_target: b, ...(b < 18.5 ? { target_warning: `A target of ${targetKg} kg is a BMI of ${b}, which is underweight (below 18.5).` } : {}) };
}
import { goalProgress } from "./goalProgress.js";
import { resolvePeriod, todayIn } from "./time.js";
import { weightProgress } from "./weightProgress.js";

export async function weightView(repo: Repo, uid: string, timeZone: string, now = new Date()) {
  const today = todayIn(timeZone, now).date;
  const [weighins, goals, profile] = await Promise.all([repo.listWeighIns(uid, 12), repo.listGoals(uid), repo.getProfile(uid)]);
  const goal = goals.find((g) => g.kind === "weight");
  const progress = weightProgress(weighins, goal, today);
  const latest = weighins.at(-1);
  const previous = weighins.at(-2);
  return {
    today,
    weighins,
    latest: latest ?? null,
    change_from_previous_kg: latest && previous ? Math.round((latest.kg - previous.kg) * 10) / 10 : null,
    goal: goal ? {
      id: goal.id, target_kg: goal.targetWeightKg ?? null, target_date: goal.targetDate ?? null, pace_kg_per_week: goal.paceKgPerWeek ?? null,
      // Set by pace: the date you get there at that pace. Set by date: the pace that date needs.
      ...(goal.paceKgPerWeek && !goal.targetDate && latest && goal.targetWeightKg !== undefined && latest.kg > goal.targetWeightKg
        ? { date_at_planned_pace: new Date(Date.parse(`${latest.date}T12:00:00Z`) + ((latest.kg - goal.targetWeightKg) / goal.paceKgPerWeek) * 7 * 86_400_000).toISOString().slice(0, 10) }
        : {}),
      ...(progress.required_pace_kg_per_week !== undefined ? { pace_needed_for_date: progress.required_pace_kg_per_week } : {}),
      ...(profile?.heightCm && goal.targetWeightKg !== undefined ? targetBmi(goal.targetWeightKg, profile.heightCm) : {}),
    } : null,
    progress,
    profile: profile ?? {},
    activity_labels: ACTIVITY_LABEL,
    calories: calorieTarget({ profile, latest, goal, requiredPace: progress.required_pace_kg_per_week, today }),
  };
}

export async function mealsView(repo: Repo, uid: string, timeZone: string, date: string, now = new Date()) {
  const [meals, weight] = await Promise.all([repo.listMeals(uid, date), weightView(repo, uid, timeZone, now)]);
  const order = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 } as const;
  meals.sort((a, b) => order[a.slot] - order[b.slot] || (a.time ?? "").localeCompare(b.time ?? ""));
  return { date, meals, total_kcal: meals.reduce((s, m) => s + m.kcal, 0), target_kcal: weight.calories.target ?? null, calories: weight.calories };
}

export async function goalsView(repo: Repo, uid: string, timeZone: string, now = new Date()) {
  const week = resolvePeriod("this_week", timeZone, now);
  const [goals, logs, timer] = await Promise.all([repo.listGoals(uid), repo.listTimeLogs(uid, week.from), repo.getTimer(uid)]);
  const progress = goalProgress(goals, logs, timer, todayIn(timeZone, now).date, now);
  const running = timer ? goals.find((g) => g.id === timer.goalId) : undefined;
  return {
    week,
    goals: progress.map((p) => ({ ...p, ...goals.find((g) => g.id === p.id)! })),
    timer: timer && running ? { goal_id: timer.goalId, goal: running.name, start: timer.start } : null,
  };
}

/** The end-of-day check-in: today's goals, sessions, tasks, food, money, and what's planned for tomorrow. */
export async function dayView(repo: Repo, uid: string, timeZone: string, now = new Date()) {
  const today = todayIn(timeZone, now).date;
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const weekStart = resolvePeriod("this_week", timeZone, now).from;
  const [goals, meals, schedule, tasks, txs, weighins] = await Promise.all([
    goalsView(repo, uid, timeZone, now),
    mealsView(repo, uid, timeZone, today, now),
    repo.listSchedule(uid, today, tomorrow),
    repo.listTasks(uid, today, tomorrow),
    repo.listTransactions(uid, today, today),
    repo.listWeighIns(uid, 2),
  ]);
  const counted = txs.filter((t) => !t.split && !t.excluded);
  const sum = (dir: "in" | "out") => counted.filter((t) => t.direction === dir).reduce((a, t) => a + t.amountKobo, 0);
  const isSunday = new Date(`${today}T12:00:00Z`).getUTCDay() === 0;
  return {
    today, tomorrow, is_sunday: isSunday,
    weighed_in_this_week: weighins.some((w) => w.date >= weekStart),
    goals: goals.goals.map(({ id, name, label, fraction, kind, done_today }) => ({ id, name, label, fraction, kind, done_today })),
    schedule_today: schedule.filter((s) => s.date === today),
    schedule_tomorrow: schedule.filter((s) => s.date === tomorrow),
    tasks_today: tasks.filter((t) => t.date === today),
    tasks_tomorrow: tasks.filter((t) => t.date === tomorrow),
    food: { total_kcal: meals.total_kcal, target_kcal: meals.target_kcal, meals: meals.meals.length },
    money: { spent_kobo: sum("out"), received_kobo: sum("in"), to_tag: counted.filter((t) => !t.category).length },
  };
}
