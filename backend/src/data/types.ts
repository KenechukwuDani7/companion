import type { Weekday } from "../lib/time.js";
import type { FinanceRepo } from "../finance/types.js";
import type { InboxRepo } from "../inbox/types.js";
import type { UsageRepo } from "../lib/usage.js";

export interface Profile {
  name?: string;
  heightCm?: number;
  dateOfBirth?: string; // YYYY-MM-DD
  sex?: "male" | "female";
  activityLevel?: "sedentary" | "light" | "moderate" | "active" | "very_active";
}

export interface Goal {
  id: string;
  name: string;
  kind: "weekly_hours" | "times_per_week" | "daily" | "weight";
  weeklyHours?: number;
  sessionsPerWeek?: number;
  targetWeightKg?: number;
  targetDate?: string;
  paceKgPerWeek?: number;
}

export interface Block {
  start: string; // HH:MM
  end: string; // HH:MM
  title: string;
}

export type Timetable = Partial<Record<Weekday, Block[]>>;

export interface Meal {
  id: string;
  date: string; // YYYY-MM-DD
  slot: "breakfast" | "lunch" | "dinner" | "snack";
  food: string;
  kcal: number;
  /** HH:MM in the user's timezone when it was logged. */
  time?: string;
}

export interface WeighIn {
  date: string; // YYYY-MM-DD
  kg: number;
  note?: string;
}

/** Time spent on a goal (a stopped timer) or a session/daily task ticked off (kind "check", 0 minutes). */
export interface TimeLog {
  id: string;
  goalId: string;
  date: string; // YYYY-MM-DD in the user's timezone (when it started)
  start: string; // ISO
  end: string; // ISO
  minutes: number;
  kind: "timer" | "check";
}

/** The one goal timer that can run at a time. */
export interface RunningTimer {
  goalId: string;
  start: string; // ISO
}

/** A one-off task for a day, planned in the end-of-day check-in or by Ichaka. */
export interface Task {
  id: string;
  date: string; // YYYY-MM-DD
  title: string;
  doneAt?: string;
  createdAt: string;
}

/** A post draft for X in the content calendar. */
export interface Draft {
  id: string;
  date: string; // YYYY-MM-DD it's planned for
  text: string;
  postedAt?: string;
  createdAt: string;
}

/** A phone registered for push notifications. */
export interface Device {
  token: string;
  platform: "android";
  updatedAt: string;
}

/** A dated item from an imported timetable (the DevCareer curriculum): a session, an event, or a deadline. */
export interface ScheduleItem {
  /** `${date}-${slug of title}`, so importing the same document again updates instead of duplicating. */
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM (09:00 when the document gives no time)
  kind: "session" | "event" | "deadline";
  /** e.g. "Concept Day (Learn)", "Capstone workshop", "Submit November event brief" */
  title: string;
  /** Topic and what it covers. */
  detail?: string;
  /** Marked proposed / tentative / optional / subject to confirmation in the document. */
  tentative?: boolean;
  /** e.g. "devcareer" */
  source: string;
  doneAt?: string;
}

/** "applying" = claimed by an Apply that is writing the change; it becomes applied or failed. */
export type ProposalStatus = "pending" | "applying" | "applied" | "dismissed" | "failed";

export interface Proposal {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  /** One line shown on the Apply card, e.g. "Move Wednesday Gym to 18:00–19:00". */
  summary: string;
  status: ProposalStatus;
  source: "chat" | "voice";
  createdAt: string; // ISO timestamp
  resolvedAt?: string;
  /** When an Apply claimed it (status applying). */
  claimedAt?: string;
  error?: string;
}

/** Storage boundary. Firestore in production, in-memory in tests. All data is per user. */
export interface Repo extends FinanceRepo, InboxRepo, UsageRepo {
  getProfile(uid: string): Promise<Profile | null>;
  listGoals(uid: string): Promise<Goal[]>;
  updateGoal(uid: string, goalId: string, patch: Partial<Omit<Goal, "id">>): Promise<void>;
  getTimetable(uid: string): Promise<Timetable>;
  setDayBlocks(uid: string, day: Weekday, blocks: Block[]): Promise<void>;
  listMeals(uid: string, date: string): Promise<Meal[]>;
  /** With id, writes that record (a retried Apply overwrites instead of adding a second one). */
  addMeal(uid: string, meal: Omit<Meal, "id">, id?: string): Promise<string>;
  listWeighIns(uid: string, limit: number): Promise<WeighIn[]>;
  /** One weigh-in per date; a second one on the same date replaces it. */
  addWeighIn(uid: string, w: WeighIn): Promise<void>;
  /** Merges into the stored profile. */
  setProfile(uid: string, p: Profile): Promise<void>;
  deleteMeal(uid: string, id: string): Promise<boolean>;
  addGoal(uid: string, g: Omit<Goal, "id">): Promise<string>;
  deleteGoal(uid: string, id: string): Promise<void>;
  getTimer(uid: string): Promise<RunningTimer | null>;
  setTimer(uid: string, t: RunningTimer | null): Promise<void>;
  addTimeLog(uid: string, l: Omit<TimeLog, "id">): Promise<string>;
  /** Logs on or after a date (YYYY-MM-DD). */
  listTimeLogs(uid: string, fromDate: string): Promise<TimeLog[]>;
  /** Items with from <= date <= to, sorted by date and time. */
  listSchedule(uid: string, from: string, to: string): Promise<ScheduleItem[]>;
  /** Creates or replaces by id; keeps doneAt of items that already exist. */
  putScheduleItems(uid: string, items: ScheduleItem[]): Promise<void>;
  setScheduleDone(uid: string, id: string, done: boolean): Promise<boolean>;
  deleteScheduleSource(uid: string, source: string): Promise<number>;
  /**
   * Replaces everything from one source with `items`, keeping doneAt for matching ids. Never leaves the
   * source empty on failure: in one atomic batch when small, else new items are written before old ones go.
   */
  replaceScheduleSource(uid: string, source: string, items: ScheduleItem[]): Promise<{ saved: number; removed: number }>;
  listTasks(uid: string, from: string, to: string): Promise<Task[]>;
  addTask(uid: string, t: Omit<Task, "id">, id?: string): Promise<string>;
  setTaskDone(uid: string, id: string, done: boolean): Promise<boolean>;
  deleteTask(uid: string, id: string): Promise<boolean>;
  listDrafts(uid: string, from: string, to: string): Promise<Draft[]>;
  addDraft(uid: string, d: Omit<Draft, "id">, id?: string): Promise<string>;
  updateDraft(uid: string, id: string, patch: { text?: string; date?: string; posted?: boolean }): Promise<boolean>;
  deleteDraft(uid: string, id: string): Promise<boolean>;
  /** Steps per day from the phone's step counter; later uploads replace a day's count. */
  putSteps(uid: string, days: { date: string; steps: number }[]): Promise<void>;
  listSteps(uid: string, from: string, to: string): Promise<{ date: string; steps: number }[]>;
  listDevices(uid: string): Promise<Device[]>;
  putDevice(uid: string, d: Device): Promise<void>;
  deleteDevice(uid: string, token: string): Promise<void>;
  createProposal(uid: string, p: Omit<Proposal, "id">): Promise<string>;
  getProposal(uid: string, id: string): Promise<Proposal | null>;
  listProposals(uid: string, status?: ProposalStatus): Promise<Proposal[]>;
  /** Moves a proposal out of "pending". Returns false if it was no longer pending. */
  resolveProposal(uid: string, id: string, status: Exclude<ProposalStatus, "pending">, error?: string): Promise<boolean>;
  /**
   * Claims a pending proposal for Apply (status "applying"). An "applying" claim older than leaseMs
   * (a crashed or timed-out Apply) can be claimed again. Returns the status it found if it can't claim.
   */
  claimProposal(uid: string, id: string, leaseMs: number): Promise<{ claimed: true } | { claimed: false; status: ProposalStatus | "missing" }>;
  /** Ends an Apply: "applied" or "failed". */
  finishProposal(uid: string, id: string, status: "applied" | "failed", error?: string): Promise<void>;
  /** Marks an already-claimed proposal as failed (the change could not be applied). */
  markProposalFailed(uid: string, id: string, error: string): Promise<void>;
}
