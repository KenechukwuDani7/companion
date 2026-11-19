/** This week's progress per goal (weeks run Monday to Sunday), from timer logs and ticked sessions. */
import type { Goal, RunningTimer, TimeLog } from "../data/types.js";

export interface GoalProgress {
  id: string;
  name: string;
  kind: Goal["kind"];
  /** e.g. "2.5h of 5h", "3 of 4 sessions", "4 of 7 days" */
  label: string;
  done: number;
  target: number;
  unit: "hours" | "sessions" | "days";
  /** 0..1 */
  fraction: number;
  /** Daily goals: ticked today. */
  done_today?: boolean;
  running?: boolean;
}

const r1 = (x: number) => Math.round(x * 10) / 10;

export function goalProgress(goals: Goal[], logs: TimeLog[], timer: RunningTimer | null, today: string, now = new Date()): GoalProgress[] {
  return goals.filter((g) => g.kind !== "weight").map((g) => {
    const mine = logs.filter((l) => l.goalId === g.id);
    const running = timer?.goalId === g.id;
    if (g.kind === "weekly_hours") {
      const live = running ? Math.max(0, (now.getTime() - Date.parse(timer!.start)) / 60_000) : 0;
      const done = r1((mine.reduce((a, l) => a + l.minutes, 0) + live) / 60);
      const target = g.weeklyHours ?? 0;
      return { id: g.id, name: g.name, kind: g.kind, label: `${done}h of ${target}h`, done, target, unit: "hours", fraction: target ? Math.min(1, done / target) : 0, running };
    }
    if (g.kind === "times_per_week") {
      const done = mine.length;
      const target = g.sessionsPerWeek ?? 0;
      return { id: g.id, name: g.name, kind: g.kind, label: `${done} of ${target} sessions`, done, target, unit: "sessions", fraction: target ? Math.min(1, done / target) : 0, running };
    }
    const days = new Set(mine.map((l) => l.date));
    return {
      id: g.id, name: g.name, kind: g.kind, label: `${days.size} of 7 days`, done: days.size, target: 7, unit: "days",
      fraction: Math.min(1, days.size / 7), done_today: days.has(today), running,
    };
  });
}
