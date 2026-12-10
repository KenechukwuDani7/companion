/** In-memory Repo for tests and local experiments. Same behaviour as FirestoreRepo. */
import { randomUUID } from "node:crypto";
import type { Weekday } from "../lib/time.js";
import { LedgerConflictError, type Category, type FinanceSyncState, type Transaction } from "../finance/types.js";
import type { GmailAccount } from "../finance/gmail.js";
import type { InboxItem, InboxKind, InboxSyncState, JobberDigest } from "../inbox/types.js";
import type { Block, Device, Draft, Goal, Meal, Profile, Proposal, ProposalStatus, Repo, RunningTimer, ScheduleItem, Task, TimeLog, Timetable, WeighIn } from "./types.js";

interface UserData {
  profile: Profile | null;
  goals: Map<string, Omit<Goal, "id">>;
  timetable: Timetable;
  meals: Map<string, Omit<Meal, "id">>;
  weighins: Map<string, WeighIn>;
  proposals: Map<string, Omit<Proposal, "id">>;
  transactions: Map<string, Omit<Transaction, "id">>;
  financeSync: FinanceSyncState | null;
  categoryMemory: Record<string, Category>;
  inbox: Map<string, Omit<InboxItem, "id">>;
  inboxSync: Partial<Record<GmailAccount, InboxSyncState>>;
  jobberSpend: Map<string, { usd: number; receivedAt: string }>;
  jobberDigest: JobberDigest | null;
  timer: RunningTimer | null;
  timeLogs: Map<string, Omit<TimeLog, "id">>;
  schedule: Map<string, Omit<ScheduleItem, "id">>;
  tasks: Map<string, Omit<Task, "id">>;
  devices: Map<string, Device>;
  drafts: Map<string, Omit<Draft, "id">>;
  steps: Map<string, number>;
}

export interface Seed {
  profile?: Profile;
  goals?: Goal[];
  timetable?: Timetable;
  meals?: Omit<Meal, "id">[];
  weighins?: WeighIn[];
  transactions?: Transaction[];
}

export class MemoryRepo implements Repo {
  private users = new Map<string, UserData>();

  seed(uid: string, s: Seed): this {
    const u = this.u(uid);
    if (s.profile) u.profile = structuredClone(s.profile);
    for (const g of s.goals ?? []) { const { id, ...rest } = g; u.goals.set(id, structuredClone(rest)); }
    if (s.timetable) u.timetable = structuredClone(s.timetable);
    for (const m of s.meals ?? []) u.meals.set(randomUUID(), structuredClone(m));
    for (const w of s.weighins ?? []) u.weighins.set(w.date, structuredClone(w));
    for (const { id, ...t } of s.transactions ?? []) u.transactions.set(id, structuredClone(t));
    return this;
  }

  private u(uid: string): UserData {
    let d = this.users.get(uid);
    if (!d) {
      d = { profile: null, goals: new Map(), timetable: {}, meals: new Map(), weighins: new Map(), proposals: new Map(), transactions: new Map(), financeSync: null, categoryMemory: {}, inbox: new Map(), inboxSync: {}, jobberSpend: new Map(), jobberDigest: null, timer: null, timeLogs: new Map(), schedule: new Map(), tasks: new Map(), devices: new Map(), drafts: new Map(), steps: new Map() };
      this.users.set(uid, d);
    }
    return d;
  }

  async getProfile(uid: string) { return structuredClone(this.u(uid).profile); }
  async listGoals(uid: string) { return [...this.u(uid).goals].map(([id, g]) => ({ id, ...structuredClone(g) })); }
  async updateGoal(uid: string, goalId: string, patch: Partial<Omit<Goal, "id">>) {
    const g = this.u(uid).goals.get(goalId);
    if (!g) throw new Error(`goal ${goalId} not found`);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete (g as Record<string, unknown>)[k];
      else (g as Record<string, unknown>)[k] = structuredClone(v);
    }
  }
  async getTimetable(uid: string) { return structuredClone(this.u(uid).timetable); }
  async setDayBlocks(uid: string, day: Weekday, blocks: Block[]) { this.u(uid).timetable[day] = structuredClone(blocks); }
  async listMeals(uid: string, date: string) {
    return [...this.u(uid).meals].filter(([, m]) => m.date === date).map(([id, m]) => ({ id, ...structuredClone(m) }));
  }
  async addMeal(uid: string, meal: Omit<Meal, "id">, given?: string) { const id = given ?? randomUUID(); this.u(uid).meals.set(id, structuredClone(meal)); return id; }
  async listWeighIns(uid: string, limit: number) {
    return [...this.u(uid).weighins.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-limit).map((w) => structuredClone(w));
  }
  async addWeighIn(uid: string, w: WeighIn) { this.u(uid).weighins.set(w.date, structuredClone(w)); }
  async setProfile(uid: string, p: Profile) { const u = this.u(uid); u.profile = { ...(u.profile ?? {}), ...structuredClone(p) }; }
  async deleteMeal(uid: string, id: string) { return this.u(uid).meals.delete(id); }
  async addGoal(uid: string, g: Omit<Goal, "id">) { const id = randomUUID(); this.u(uid).goals.set(id, structuredClone(g)); return id; }
  async deleteGoal(uid: string, id: string) { this.u(uid).goals.delete(id); }
  async getTimer(uid: string) { return structuredClone(this.u(uid).timer); }
  async setTimer(uid: string, t: RunningTimer | null) { this.u(uid).timer = structuredClone(t); }
  async addTimeLog(uid: string, l: Omit<TimeLog, "id">) { const id = randomUUID(); this.u(uid).timeLogs.set(id, structuredClone(l)); return id; }
  async listTimeLogs(uid: string, fromDate: string) {
    return [...this.u(uid).timeLogs].filter(([, l]) => l.date >= fromDate).map(([id, l]) => ({ id, ...structuredClone(l) }));
  }
  async listSchedule(uid: string, from: string, to: string) {
    return [...this.u(uid).schedule].map(([id, s]) => ({ id, ...structuredClone(s) }))
      .filter((s) => s.date >= from && s.date <= to)
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  }
  async putScheduleItems(uid: string, items: ScheduleItem[]) {
    const s = this.u(uid).schedule;
    for (const { id, ...it } of items) {
      const doneAt = s.get(id)?.doneAt;
      s.set(id, structuredClone({ ...it, ...(doneAt ? { doneAt } : {}) }));
    }
  }
  async setScheduleDone(uid: string, id: string, done: boolean) {
    const it = this.u(uid).schedule.get(id);
    if (!it) return false;
    if (done) it.doneAt = new Date().toISOString(); else delete it.doneAt;
    return true;
  }
  async replaceScheduleSource(uid: string, source: string, items: ScheduleItem[]) {
    const s = this.u(uid).schedule;
    const keep = new Set(items.map((i) => i.id));
    const next = new Map(s);
    for (const { id, ...it } of items) { const doneAt = s.get(id)?.doneAt; next.set(id, structuredClone({ ...it, ...(doneAt ? { doneAt } : {}) })); }
    let removed = 0;
    for (const [id, it] of s) if (it.source === source && !keep.has(id)) { next.delete(id); removed++; }
    this.u(uid).schedule = next; // swapped in one step
    return { saved: items.length, removed };
  }
  async deleteScheduleSource(uid: string, source: string) {
    const s = this.u(uid).schedule; let n = 0;
    for (const [id, it] of s) if (it.source === source) { s.delete(id); n++; }
    return n;
  }
  async listTasks(uid: string, from: string, to: string) {
    return [...this.u(uid).tasks].map(([id, t]) => ({ id, ...structuredClone(t) }))
      .filter((t) => t.date >= from && t.date <= to).sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  }
  async addTask(uid: string, t: Omit<Task, "id">, given?: string) { const id = given ?? randomUUID(); this.u(uid).tasks.set(id, structuredClone(t)); return id; }
  async setTaskDone(uid: string, id: string, done: boolean) {
    const t = this.u(uid).tasks.get(id); if (!t) return false;
    if (done) t.doneAt = new Date().toISOString(); else delete t.doneAt; return true;
  }
  async deleteTask(uid: string, id: string) { return this.u(uid).tasks.delete(id); }
  async listDrafts(uid: string, from: string, to: string) {
    return [...this.u(uid).drafts].map(([id, d]) => ({ id, ...structuredClone(d) }))
      .filter((d) => d.date >= from && d.date <= to).sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  }
  async addDraft(uid: string, d: Omit<Draft, "id">, given?: string) { const id = given ?? randomUUID(); this.u(uid).drafts.set(id, structuredClone(d)); return id; }
  async updateDraft(uid: string, id: string, p: { text?: string; date?: string; posted?: boolean }) {
    const d = this.u(uid).drafts.get(id); if (!d) return false;
    if (p.text !== undefined) d.text = p.text;
    if (p.date !== undefined) d.date = p.date;
    if (p.posted === true) d.postedAt = new Date().toISOString(); else if (p.posted === false) delete d.postedAt;
    return true;
  }
  async deleteDraft(uid: string, id: string) { return this.u(uid).drafts.delete(id); }
  async putSteps(uid: string, days: { date: string; steps: number }[]) { for (const d of days) this.u(uid).steps.set(d.date, d.steps); }
  async listSteps(uid: string, from: string, to: string) {
    return [...this.u(uid).steps].filter(([d]) => d >= from && d <= to).map(([date, steps]) => ({ date, steps })).sort((a, b) => a.date.localeCompare(b.date));
  }
  private usage = new Map<string, Record<string, { usd: number; calls: number; input_tokens: number; output_tokens: number }>>();
  private leases = new Map<string, number>();
  async tryLease(uid: string, key: string, ms: number) {
    const k = `${uid}:${key}`, until = this.leases.get(k) ?? 0;
    if (until > Date.now()) return false;
    this.leases.set(k, Date.now() + ms);
    return true;
  }
  async releaseLease(uid: string, key: string) { this.leases.delete(`${uid}:${key}`); }
  async addUsage(uid: string, date: string, route: string, _model: string, t: { inputTokens: number; outputTokens: number }, usd: number) {
    const k = `${uid}:${date}`;
    const day = this.usage.get(k) ?? {};
    const r = (day[route] ??= { usd: 0, calls: 0, input_tokens: 0, output_tokens: 0 });
    r.usd += usd; r.calls++; r.input_tokens += t.inputTokens; r.output_tokens += t.outputTokens;
    this.usage.set(k, day);
  }
  async getUsage(uid: string, date: string) {
    const by_route = structuredClone(this.usage.get(`${uid}:${date}`) ?? {});
    return { total_usd: Object.values(by_route).reduce((a, r) => a + r.usd, 0), by_route };
  }
  async listDevices(uid: string) { return [...this.u(uid).devices.values()].map((d) => structuredClone(d)); }
  async putDevice(uid: string, d: Device) { this.u(uid).devices.set(d.token, structuredClone(d)); }
  async deleteDevice(uid: string, token: string) { this.u(uid).devices.delete(token); }
  async createProposal(uid: string, p: Omit<Proposal, "id">) { const id = randomUUID(); this.u(uid).proposals.set(id, structuredClone(p)); return id; }
  async getProposal(uid: string, id: string) { const p = this.u(uid).proposals.get(id); return p ? { id, ...structuredClone(p) } : null; }
  async listProposals(uid: string, status?: ProposalStatus) {
    return [...this.u(uid).proposals]
      .filter(([, p]) => !status || p.status === status)
      .map(([id, p]) => ({ id, ...structuredClone(p) }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async resolveProposal(uid: string, id: string, status: Exclude<ProposalStatus, "pending">, error?: string) {
    const p = this.u(uid).proposals.get(id);
    if (!p || p.status !== "pending") return false;
    Object.assign(p, { status, resolvedAt: new Date().toISOString(), ...(error ? { error } : {}) });
    return true;
  }
  async claimProposal(uid: string, id: string, leaseMs: number) {
    const p = this.u(uid).proposals.get(id);
    if (!p) return { claimed: false as const, status: "missing" as const };
    const expired = p.status === "applying" && Date.now() - Date.parse(p.claimedAt ?? "") > leaseMs;
    if (p.status !== "pending" && !expired) return { claimed: false as const, status: p.status };
    Object.assign(p, { status: "applying", claimedAt: new Date().toISOString() });
    return { claimed: true as const };
  }
  async finishProposal(uid: string, id: string, status: "applied" | "failed", error?: string) {
    const p = this.u(uid).proposals.get(id);
    if (p) Object.assign(p, { status, resolvedAt: new Date().toISOString(), ...(error ? { error } : {}) });
  }
  async markProposalFailed(uid: string, id: string, error: string) {
    const p = this.u(uid).proposals.get(id);
    if (p) Object.assign(p, { status: "failed", error, resolvedAt: new Date().toISOString() });
  }
  async addTransactionsIfNew(uid: string, txs: Transaction[]) {
    const u = this.u(uid); let added = 0;
    for (const { id, ...t } of txs) if (!u.transactions.has(id)) { u.transactions.set(id, structuredClone(t)); added++; }
    return added;
  }
  async listTransactions(uid: string, from: string, to: string) {
    return [...this.u(uid).transactions].filter(([, t]) => t.date >= from && t.date <= to).map(([id, t]) => ({ id, ...structuredClone(t) }));
  }
  async getTransaction(uid: string, id: string) { const t = this.u(uid).transactions.get(id); return t ? { id, ...structuredClone(t) } : null; }
  async setTransactionCategory(uid: string, id: string, category: Category, source: "auto" | "user") {
    const t = this.u(uid).transactions.get(id); if (!t) throw new Error(`transaction ${id} not found`);
    Object.assign(t, { category, categorySource: source });
  }
  async putTransaction(uid: string, { id, ...t }: Transaction) { this.u(uid).transactions.set(id, structuredClone(t)); }
  async deleteTransaction(uid: string, id: string) { this.u(uid).transactions.delete(id); }
  async writeTransactions(uid: string, c: { put?: Transaction[]; delete?: string[]; expect?: { id: string; amountKobo: number; direction: "in" | "out" } }) {
    const m = this.u(uid).transactions;
    if (c.expect) {
      const cur = m.get(c.expect.id);
      if (!cur || cur.amountKobo !== c.expect.amountKobo || cur.direction !== c.expect.direction) throw new LedgerConflictError("that balance change has changed; reload and try again");
    }
    for (const id of c.delete ?? []) m.delete(id);
    for (const { id, ...t } of c.put ?? []) m.set(id, structuredClone(t));
  }
  async listTransactionsBySource(uid: string, source: Transaction["source"], from: string) {
    return [...this.u(uid).transactions].filter(([, t]) => t.source === source && t.date >= from).map(([id, t]) => ({ id, ...structuredClone(t) }));
  }
  async getFinanceSync(uid: string) { return structuredClone(this.u(uid).financeSync); }
  async setFinanceSync(uid: string, s: FinanceSyncState) { this.u(uid).financeSync = structuredClone(s); }
  async getCategoryMemory(uid: string) { return { ...this.u(uid).categoryMemory }; }
  async rememberCategory(uid: string, key: string, category: Category) { this.u(uid).categoryMemory[key] = category; }
  async addInboxItemsIfNew(uid: string, items: InboxItem[]) {
    const u = this.u(uid); const added: InboxItem[] = [];
    for (const it of items) { const { id, ...rest } = it; if (!u.inbox.has(id)) { u.inbox.set(id, structuredClone(rest)); added.push(it); } }
    return added;
  }
  async existingInboxIds(uid: string, ids: string[]) { const u = this.u(uid); return new Set(ids.filter((i) => u.inbox.has(i))); }
  async listInbox(uid: string, opts: { account?: GmailAccount; kinds?: InboxKind[]; visibleOnly?: boolean; since?: string; limit?: number }) {
    return [...this.u(uid).inbox].map(([id, x]) => ({ id, ...structuredClone(x) }))
      .filter((x) => (!opts.since || x.receivedAt >= opts.since) && (!opts.account || x.account === opts.account) && (!opts.kinds || opts.kinds.includes(x.kind)) && (!opts.visibleOnly || x.visible))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).slice(0, opts.limit ?? 100);
  }
  async updateInboxItem(uid: string, id: string, patch: Partial<Omit<InboxItem, "id">> & { retry?: boolean | undefined }) {
    const it = this.u(uid).inbox.get(id); if (!it) return;
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete (it as Record<string, unknown>)[k]; else (it as Record<string, unknown>)[k] = structuredClone(v); }
  }
  async markInboxDone(uid: string, id: string, done: boolean) {
    const x = this.u(uid).inbox.get(id); if (!x) return false;
    if (done) x.doneAt = new Date().toISOString(); else delete x.doneAt;
    return true;
  }
  async getInboxSync(uid: string, account: GmailAccount) { return structuredClone(this.u(uid).inboxSync[account] ?? null); }
  async setInboxSync(uid: string, account: GmailAccount, s: InboxSyncState) { this.u(uid).inboxSync[account] = structuredClone(s); }
  async setJobberSpend(uid: string, date: string, usd: number, receivedAt: string) {
    const u = this.u(uid); const cur = u.jobberSpend.get(date);
    if (!cur || cur.receivedAt < receivedAt) u.jobberSpend.set(date, { usd, receivedAt });
  }
  async getJobberSpend(uid: string, from: string, to: string) {
    return [...this.u(uid).jobberSpend].filter(([d]) => d >= from && d <= to).map(([date, v]) => ({ date, usd: v.usd }));
  }
  async setJobberDigest(uid: string, d: JobberDigest) { this.u(uid).jobberDigest = structuredClone(d); }
  async getJobberDigest(uid: string) { return structuredClone(this.u(uid).jobberDigest); }
}
