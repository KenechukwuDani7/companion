/**
 * Firestore layout (all under users/{uid}):
 *   meta/profile                 Profile
 *   goals/{goalId}               Goal (without id)
 *   timetable/{Mon..Sun}         { blocks: Block[] }
 *   meals/{autoId}               Meal (without id)
 *   weighins/{YYYY-MM-DD}        WeighIn
 *   timeLogs/{autoId}            TimeLog (without id): goal time from timers, and ticked sessions
 *   meta/timer                   RunningTimer (absent when no timer runs)
 *   schedule/{date-slug}         ScheduleItem (without id): imported timetable sessions, events, deadlines
 *   tasks/{autoId}               Task (without id): one-off tasks for a day
 *   devices/{token tail}         Device: phones registered for push notifications
 *   drafts/{autoId}              Draft (without id): X post drafts in the content calendar
 *   steps/{YYYY-MM-DD}           { steps }: from the phone's step counter
 *   usage/{YYYY-MM-DD}           AI spend estimate by route and model (lib/usage.ts)
 *   proposals/{autoId}           Proposal (without id)
 *   transactions/{reference}     Transaction (without id)
 *   meta/financeSync             FinanceSyncState
 *   meta/categoryMemory          { [counterpartyKey]: Category }
 *   inbox/{account:gmailId}      InboxItem (without id)
 *   meta/inboxSync_{account}     InboxSyncState
 *   jobberSpend/{YYYY-MM-DD}     { usd, receivedAt }
 *   meta/jobberDigest            JobberDigest
 */
import { FieldPath, FieldValue, type Firestore } from "firebase-admin/firestore";
import { WEEKDAYS, type Weekday } from "../lib/time.js";
import { LedgerConflictError, type Category, type FinanceSyncState, type Transaction } from "../finance/types.js";
import type { GmailAccount } from "../finance/gmail.js";
import type { InboxItem, InboxKind, InboxSyncState, JobberDigest } from "../inbox/types.js";
import type { Block, Device, Draft, Goal, Meal, Profile, Proposal, ProposalStatus, Repo, RunningTimer, ScheduleItem, Task, TimeLog, Timetable, WeighIn } from "./types.js";

export class FirestoreRepo implements Repo {
  constructor(private readonly db: Firestore) {}

  private user(uid: string) {
    return this.db.collection("users").doc(uid);
  }

  async getProfile(uid: string): Promise<Profile | null> {
    const s = await this.user(uid).collection("meta").doc("profile").get();
    return s.exists ? (s.data() as Profile) : null;
  }

  async listGoals(uid: string): Promise<Goal[]> {
    const q = await this.user(uid).collection("goals").get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Goal, "id">) }));
  }

  /** Keys present with value undefined are removed from the goal. */
  async updateGoal(uid: string, goalId: string, patch: Partial<Omit<Goal, "id">>): Promise<void> {
    const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? FieldValue.delete() : v]));
    await this.user(uid).collection("goals").doc(goalId).update(data);
  }

  async getTimetable(uid: string): Promise<Timetable> {
    const q = await this.user(uid).collection("timetable").get();
    const t: Timetable = {};
    for (const d of q.docs) {
      if ((WEEKDAYS as readonly string[]).includes(d.id)) t[d.id as Weekday] = (d.data().blocks ?? []) as Block[];
    }
    return t;
  }

  async setDayBlocks(uid: string, day: Weekday, blocks: Block[]): Promise<void> {
    await this.user(uid).collection("timetable").doc(day).set({ blocks });
  }

  async listMeals(uid: string, date: string): Promise<Meal[]> {
    const q = await this.user(uid).collection("meals").where("date", "==", date).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Meal, "id">) }));
  }

  async addMeal(uid: string, meal: Omit<Meal, "id">, id?: string): Promise<string> {
    return this.addTo(uid, "meals", meal, id);
  }

  /** Adds a record; with an id, sets that one, so repeating the call never makes a second record. */
  private async addTo(uid: string, collection: string, data: object, id?: string): Promise<string> {
    const col = this.user(uid).collection(collection);
    if (!id) return (await col.add(data)).id;
    await col.doc(id).set(data);
    return id;
  }

  async listWeighIns(uid: string, limit: number): Promise<WeighIn[]> {
    const q = await this.user(uid).collection("weighins").orderBy("date", "desc").limit(limit).get();
    return q.docs.map((d) => d.data() as WeighIn).reverse();
  }

  async addWeighIn(uid: string, w: WeighIn): Promise<void> {
    await this.user(uid).collection("weighins").doc(w.date).set(w);
  }

  async setProfile(uid: string, p: Profile): Promise<void> {
    await this.user(uid).collection("meta").doc("profile").set(p, { merge: true });
  }

  async deleteMeal(uid: string, id: string): Promise<boolean> {
    const ref = this.user(uid).collection("meals").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.delete();
    return true;
  }

  async addGoal(uid: string, g: Omit<Goal, "id">): Promise<string> {
    return (await this.user(uid).collection("goals").add(g)).id;
  }

  async deleteGoal(uid: string, id: string): Promise<void> {
    await this.user(uid).collection("goals").doc(id).delete();
  }

  async getTimer(uid: string): Promise<RunningTimer | null> {
    const s = await this.user(uid).collection("meta").doc("timer").get();
    const d = s.data() as { goalId?: string; start?: string } | undefined;
    return d?.goalId && d.start ? { goalId: d.goalId, start: d.start } : null;
  }

  async setTimer(uid: string, t: RunningTimer | null): Promise<void> {
    const ref = this.user(uid).collection("meta").doc("timer");
    if (t) await ref.set(t);
    else await ref.delete();
  }

  async addTimeLog(uid: string, l: Omit<TimeLog, "id">): Promise<string> {
    return (await this.user(uid).collection("timeLogs").add(l)).id;
  }

  async listTimeLogs(uid: string, fromDate: string): Promise<TimeLog[]> {
    const q = await this.user(uid).collection("timeLogs").where("date", ">=", fromDate).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TimeLog, "id">) }));
  }

  async listSchedule(uid: string, from: string, to: string): Promise<ScheduleItem[]> {
    const q = await this.user(uid).collection("schedule").where("date", ">=", from).where("date", "<=", to).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ScheduleItem, "id">) }))
      .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  }

  async putScheduleItems(uid: string, items: ScheduleItem[]): Promise<void> {
    const col = this.user(uid).collection("schedule");
    for (let i = 0; i < items.length; i += 400) {
      const chunk = items.slice(i, i + 400);
      const existing = await this.db.getAll(...chunk.map((it) => col.doc(it.id)), { fieldMask: ["doneAt"] });
      const done = new Map(existing.filter((s) => s.exists && s.get("doneAt")).map((s) => [s.id, s.get("doneAt") as string]));
      const batch = this.db.batch();
      for (const { id, ...it } of chunk) batch.set(col.doc(id), { ...it, ...(done.has(id) ? { doneAt: done.get(id) } : {}) });
      await batch.commit();
    }
  }

  async setScheduleDone(uid: string, id: string, done: boolean): Promise<boolean> {
    const ref = this.user(uid).collection("schedule").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.update({ doneAt: done ? new Date().toISOString() : FieldValue.delete() });
    return true;
  }

  async replaceScheduleSource(uid: string, source: string, items: ScheduleItem[]): Promise<{ saved: number; removed: number }> {
    const col = this.user(uid).collection("schedule");
    const old = await col.where("source", "==", source).get();
    const done = new Map(old.docs.filter((d) => d.get("doneAt")).map((d) => [d.id, d.get("doneAt") as string]));
    const keep = new Set(items.map((i) => i.id));
    const stale = old.docs.filter((d) => !keep.has(d.id));
    const write = (b: FirebaseFirestore.WriteBatch, chunk: ScheduleItem[]) => {
      for (const { id, ...it } of chunk) b.set(col.doc(id), { ...it, ...(done.has(id) ? { doneAt: done.get(id) } : {}) });
    };
    if (items.length + stale.length <= 450) {
      const b = this.db.batch();
      write(b, items);
      for (const d of stale) b.delete(d.ref);
      await b.commit();
    } else {
      for (let i = 0; i < items.length; i += 400) { const b = this.db.batch(); write(b, items.slice(i, i + 400)); await b.commit(); }
      for (let i = 0; i < stale.length; i += 400) { const b = this.db.batch(); for (const d of stale.slice(i, i + 400)) b.delete(d.ref); await b.commit(); }
    }
    return { saved: items.length, removed: stale.length };
  }

  async deleteScheduleSource(uid: string, source: string): Promise<number> {
    const q = await this.user(uid).collection("schedule").where("source", "==", source).get();
    const batch = this.db.batch();
    for (const d of q.docs) batch.delete(d.ref);
    await batch.commit();
    return q.size;
  }

  async listTasks(uid: string, from: string, to: string): Promise<Task[]> {
    const q = await this.user(uid).collection("tasks").where("date", ">=", from).where("date", "<=", to).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Task, "id">) }))
      .sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  }

  async addTask(uid: string, t: Omit<Task, "id">, id?: string): Promise<string> {
    return this.addTo(uid, "tasks", t, id);
  }

  async setTaskDone(uid: string, id: string, done: boolean): Promise<boolean> {
    const ref = this.user(uid).collection("tasks").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.update({ doneAt: done ? new Date().toISOString() : FieldValue.delete() });
    return true;
  }

  async deleteTask(uid: string, id: string): Promise<boolean> {
    const ref = this.user(uid).collection("tasks").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.delete();
    return true;
  }

  async listDrafts(uid: string, from: string, to: string): Promise<Draft[]> {
    const q = await this.user(uid).collection("drafts").where("date", ">=", from).where("date", "<=", to).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Draft, "id">) }))
      .sort((a, b) => `${a.date}${a.createdAt}`.localeCompare(`${b.date}${b.createdAt}`));
  }

  async addDraft(uid: string, d: Omit<Draft, "id">, id?: string): Promise<string> {
    return this.addTo(uid, "drafts", d, id);
  }

  async updateDraft(uid: string, id: string, p: { text?: string; date?: string; posted?: boolean }): Promise<boolean> {
    const ref = this.user(uid).collection("drafts").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.update({
      ...(p.text !== undefined ? { text: p.text } : {}), ...(p.date !== undefined ? { date: p.date } : {}),
      ...(p.posted === true ? { postedAt: new Date().toISOString() } : p.posted === false ? { postedAt: FieldValue.delete() } : {}),
    });
    return true;
  }

  async deleteDraft(uid: string, id: string): Promise<boolean> {
    const ref = this.user(uid).collection("drafts").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.delete();
    return true;
  }

  async putSteps(uid: string, days: { date: string; steps: number }[]): Promise<void> {
    const batch = this.db.batch();
    for (const d of days) batch.set(this.user(uid).collection("steps").doc(d.date), { steps: d.steps, updatedAt: new Date().toISOString() });
    await batch.commit();
  }

  async listSteps(uid: string, from: string, to: string): Promise<{ date: string; steps: number }[]> {
    const q = await this.user(uid).collection("steps").where(FieldPath.documentId(), ">=", from).where(FieldPath.documentId(), "<=", to).get();
    return q.docs.map((d) => ({ date: d.id, steps: Number(d.get("steps") ?? 0) })).sort((a, b) => a.date.localeCompare(b.date));
  }

  async tryLease(uid: string, key: string, ms: number): Promise<boolean> {
    const ref = this.user(uid).collection("meta").doc(`lease_${key}`);
    return this.db.runTransaction(async (tx) => {
      const until = Number((await tx.get(ref)).get("until") ?? 0);
      if (until > Date.now()) return false;
      tx.set(ref, { until: Date.now() + ms });
      return true;
    });
  }

  async releaseLease(uid: string, key: string): Promise<void> {
    await this.user(uid).collection("meta").doc(`lease_${key}`).delete();
  }

  async addUsage(uid: string, date: string, route: string, model: string, t: { inputTokens: number; outputTokens: number }, usd: number): Promise<void> {
    const inc = FieldValue.increment;
    await this.user(uid).collection("usage").doc(date).set({
      total_usd: inc(usd),
      by_route: { [route]: { usd: inc(usd), calls: inc(1), input_tokens: inc(t.inputTokens), output_tokens: inc(t.outputTokens) } },
      by_model: { [model.replace(/[.:]/g, "_")]: { usd: inc(usd), calls: inc(1) } },
    }, { merge: true });
  }

  async getUsage(uid: string, date: string) {
    const d = (await this.user(uid).collection("usage").doc(date).get()).data() ?? {};
    return { total_usd: Number(d.total_usd ?? 0), by_route: (d.by_route ?? {}) as Record<string, { usd: number; calls: number; input_tokens: number; output_tokens: number }> };
  }

  async listDevices(uid: string): Promise<Device[]> {
    return (await this.user(uid).collection("devices").get()).docs.map((d) => d.data() as Device);
  }

  /** Doc id is a hash-free slice of the token (tokens are long and URL-safe). */
  async putDevice(uid: string, d: Device): Promise<void> {
    await this.user(uid).collection("devices").doc(d.token.slice(-60).replace(/[^A-Za-z0-9_-]/g, "_")).set(d);
  }

  async deleteDevice(uid: string, token: string): Promise<void> {
    await this.user(uid).collection("devices").doc(token.slice(-60).replace(/[^A-Za-z0-9_-]/g, "_")).delete();
  }

  async createProposal(uid: string, p: Omit<Proposal, "id">): Promise<string> {
    const ref = await this.user(uid).collection("proposals").add(p);
    return ref.id;
  }

  async getProposal(uid: string, id: string): Promise<Proposal | null> {
    const s = await this.user(uid).collection("proposals").doc(id).get();
    return s.exists ? { id: s.id, ...(s.data() as Omit<Proposal, "id">) } : null;
  }

  async listProposals(uid: string, status?: ProposalStatus): Promise<Proposal[]> {
    let q: FirebaseFirestore.Query = this.user(uid).collection("proposals");
    if (status) q = q.where("status", "==", status);
    const r = await q.get();
    return r.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<Proposal, "id">) }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async resolveProposal(uid: string, id: string, status: Exclude<ProposalStatus, "pending">, error?: string): Promise<boolean> {
    const ref = this.user(uid).collection("proposals").doc(id);
    return this.db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists || s.data()?.status !== "pending") return false;
      tx.update(ref, { status, resolvedAt: new Date().toISOString(), ...(error ? { error } : {}) });
      return true;
    });
  }

  async claimProposal(uid: string, id: string, leaseMs: number): Promise<{ claimed: true } | { claimed: false; status: ProposalStatus | "missing" }> {
    const ref = this.user(uid).collection("proposals").doc(id);
    return this.db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { claimed: false as const, status: "missing" as const };
      const d = s.data() as Proposal;
      const expired = d.status === "applying" && Date.now() - Date.parse(d.claimedAt ?? "") > leaseMs;
      if (d.status !== "pending" && !expired) return { claimed: false as const, status: d.status };
      tx.update(ref, { status: "applying", claimedAt: new Date().toISOString() });
      return { claimed: true as const };
    });
  }

  async finishProposal(uid: string, id: string, status: "applied" | "failed", error?: string): Promise<void> {
    await this.user(uid).collection("proposals").doc(id).update({ status, resolvedAt: new Date().toISOString(), ...(error ? { error } : {}) });
  }

  async markProposalFailed(uid: string, id: string, error: string): Promise<void> {
    await this.user(uid).collection("proposals").doc(id).update({ status: "failed", error, resolvedAt: new Date().toISOString() });
  }

  async addTransactionsIfNew(uid: string, txs: Transaction[]): Promise<number> {
    let added = 0;
    for (const { id, ...rest } of txs) {
      try {
        await this.user(uid).collection("transactions").doc(id).create(rest);
        added++;
      } catch (err) {
        if ((err as { code?: number }).code !== 6) throw err; // 6 = ALREADY_EXISTS
      }
    }
    return added;
  }

  async listTransactions(uid: string, from: string, to: string): Promise<Transaction[]> {
    const q = await this.user(uid).collection("transactions").where("date", ">=", from).where("date", "<=", to).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Transaction, "id">) }));
  }

  async getTransaction(uid: string, id: string): Promise<Transaction | null> {
    const s = await this.user(uid).collection("transactions").doc(id).get();
    return s.exists ? { id: s.id, ...(s.data() as Omit<Transaction, "id">) } : null;
  }

  async setTransactionCategory(uid: string, id: string, category: Category, source: "auto" | "user"): Promise<void> {
    await this.user(uid).collection("transactions").doc(id).update({ category, categorySource: source });
  }

  async putTransaction(uid: string, { id, ...rest }: Transaction): Promise<void> {
    await this.user(uid).collection("transactions").doc(id).set(rest);
  }

  async deleteTransaction(uid: string, id: string): Promise<void> {
    await this.user(uid).collection("transactions").doc(id).delete();
  }

  async writeTransactions(uid: string, c: { put?: Transaction[]; delete?: string[]; expect?: { id: string; amountKobo: number; direction: "in" | "out" } }): Promise<void> {
    const col = this.user(uid).collection("transactions");
    if ((c.put?.length ?? 0) + (c.delete?.length ?? 0) > 450) throw new Error("ledger change too large for one transaction");
    await this.db.runTransaction(async (tx) => {
      if (c.expect) {
        const s = await tx.get(col.doc(c.expect.id));
        const d = s.data() as Transaction | undefined;
        if (!d || d.amountKobo !== c.expect.amountKobo || d.direction !== c.expect.direction) throw new LedgerConflictError("that balance change has changed; reload and try again");
      }
      for (const id of c.delete ?? []) tx.delete(col.doc(id));
      for (const { id, ...t } of c.put ?? []) tx.set(col.doc(id), t);
    });
  }

  async listTransactionsBySource(uid: string, source: Transaction["source"], from: string): Promise<Transaction[]> {
    const q = await this.user(uid).collection("transactions").where("source", "==", source).get();
    return q.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Transaction, "id">) })).filter((t) => t.date >= from);
  }

  async getFinanceSync(uid: string): Promise<FinanceSyncState | null> {
    const s = await this.user(uid).collection("meta").doc("financeSync").get();
    return s.exists ? (s.data() as FinanceSyncState) : null;
  }

  async setFinanceSync(uid: string, s: FinanceSyncState): Promise<void> {
    await this.user(uid).collection("meta").doc("financeSync").set(s);
  }

  async getCategoryMemory(uid: string): Promise<Record<string, Category>> {
    const s = await this.user(uid).collection("meta").doc("categoryMemory").get();
    return (s.data() ?? {}) as Record<string, Category>;
  }

  async rememberCategory(uid: string, key: string, category: Category): Promise<void> {
    await this.user(uid).collection("meta").doc("categoryMemory").set({ [key]: category }, { merge: true });
  }

  // ---------- inbox ----------

  async addInboxItemsIfNew(uid: string, items: InboxItem[]): Promise<InboxItem[]> {
    const added: InboxItem[] = [];
    for (const it of items) {
      const { id, ...rest } = it;
      try {
        await this.user(uid).collection("inbox").doc(id).create(rest);
        added.push(it);
      } catch (err) {
        if ((err as { code?: number }).code !== 6) throw err; // ALREADY_EXISTS
      }
    }
    return added;
  }

  async existingInboxIds(uid: string, ids: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const refs = ids.slice(i, i + 100).map((id) => this.user(uid).collection("inbox").doc(id));
      if (!refs.length) continue;
      for (const s of await this.db.getAll(...refs, { fieldMask: ["kind"] })) if (s.exists) out.add(s.id);
    }
    return out;
  }

  async listInbox(uid: string, opts: { account?: GmailAccount; kinds?: InboxKind[]; visibleOnly?: boolean; since?: string; limit?: number }): Promise<InboxItem[]> {
    let q: FirebaseFirestore.Query = this.user(uid).collection("inbox");
    if (opts.since) q = q.where("receivedAt", ">=", opts.since);
    // Filters below run in memory, so read extra rows only when there's something to filter.
    const filtering = Boolean(opts.account || opts.kinds || opts.visibleOnly);
    const r = await q.orderBy("receivedAt", "desc").limit(Math.min(opts.limit ?? 100, 500) * (filtering ? 3 : 1)).get();
    return r.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<InboxItem, "id">) }))
      .filter((x) => (!opts.account || x.account === opts.account) && (!opts.kinds || opts.kinds.includes(x.kind)) && (!opts.visibleOnly || x.visible))
      .slice(0, opts.limit ?? 100);
  }

  async updateInboxItem(uid: string, id: string, patch: Partial<Omit<InboxItem, "id">> & { retry?: boolean | undefined }): Promise<void> {
    const data = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? FieldValue.delete() : v]));
    await this.user(uid).collection("inbox").doc(id).update(data);
  }

  async markInboxDone(uid: string, id: string, done: boolean): Promise<boolean> {
    const ref = this.user(uid).collection("inbox").doc(id);
    if (!(await ref.get()).exists) return false;
    await ref.update(done ? { doneAt: new Date().toISOString() } : { doneAt: FieldValue.delete() });
    return true;
  }

  async getInboxSync(uid: string, account: GmailAccount): Promise<InboxSyncState | null> {
    const s = await this.user(uid).collection("meta").doc(`inboxSync_${account}`).get();
    return s.exists ? (s.data() as InboxSyncState) : null;
  }

  async setInboxSync(uid: string, account: GmailAccount, s: InboxSyncState): Promise<void> {
    await this.user(uid).collection("meta").doc(`inboxSync_${account}`).set(s);
  }

  async setJobberSpend(uid: string, date: string, usd: number, receivedAt: string): Promise<void> {
    const ref = this.user(uid).collection("jobberSpend").doc(date);
    await this.db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (!cur.exists || String(cur.data()?.receivedAt) < receivedAt) tx.set(ref, { usd, receivedAt });
    });
  }

  async getJobberSpend(uid: string, from: string, to: string): Promise<{ date: string; usd: number }[]> {
    const q = await this.user(uid).collection("jobberSpend").where(FieldPath.documentId(), ">=", from).where(FieldPath.documentId(), "<=", to).get();
    return q.docs.map((d) => ({ date: d.id, usd: Number(d.data().usd) }));
  }

  async setJobberDigest(uid: string, d: JobberDigest): Promise<void> {
    await this.user(uid).collection("meta").doc("jobberDigest").set(d);
  }

  async getJobberDigest(uid: string): Promise<JobberDigest | null> {
    const s = await this.user(uid).collection("meta").doc("jobberDigest").get();
    return s.exists ? (s.data() as JobberDigest) : null;
  }
}
