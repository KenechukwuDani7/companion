import type { GmailAccount } from "../finance/gmail.js";

export type InboxKind =
  | "hiring_reply" // personal: a reply about a job the owner applied to
  | "startup_program" // work: credits, accelerators, VCs, programs Bent applied to
  | "bent_join_request" // work: Bent's own "New join request waiting" report
  | "bent_application" // work: someone applying to join Bent
  | "jobber_status" // personal: daily status; only the AI spend is used
  | "jobber_digest" // personal: "N jobs + M opportunities to apply for"
  | "jobber_alert" // personal: Jobber incidents; hidden
  | "opay" // personal: handled by Finances; hidden
  | "noise" // alerts, bounces, login codes, newsletters
  | "other";

export interface InboxItem {
  /** `${account}:${gmailMessageId}` */
  id: string;
  account: GmailAccount;
  gmailId: string;
  threadId?: string;
  receivedAt: string; // ISO
  date: string; // YYYY-MM-DD in the user's timezone
  from: string; // address
  fromName: string;
  subject: string;
  kind: InboxKind;
  /** Shown in the inbox list. Hidden items are stored only so they aren't re-read. */
  visible: boolean;
  /** Should buzz the phone (delivered once the app exists). */
  notify: boolean;
  /** One line for the list. */
  summary: string;
  data?: Record<string, unknown>;
  classifiedBy: "rule" | "model" | "default";
  /** The model call failed or the per-run limit was reached: sort it again on a later sync. */
  retry?: boolean;
  /** Read in Gmail or opened from the app. Not the same as done for mail that needs action. */
  readAt?: string;
  doneAt?: string;
}

/** Mail that needs the user to do something stays open until it's marked done (or archived in Gmail). */
export const needsAction = (i: Pick<InboxItem, "notify" | "kind" | "data">) =>
  i.notify || i.kind === "hiring_reply" || (i.kind === "startup_program" && Boolean(i.data?.actionOrDecision)) || i.kind === "bent_application";

export interface JobberDigest {
  date: string;
  jobs: number;
  opportunities: number;
  /** The owner's Jobber page (fragment removed). */
  url?: string;
  receivedAt: string;
}

export interface InboxSyncState {
  syncedThrough: number;
  lastRunAt: string;
  lastAdded: number;
  /** Gmail history id already handled (push). */
  historyId?: string;
  /** When the Gmail watch runs out (renewed daily). */
  watchExpiration?: string;
}

export interface InboxRepo {
  /** Inserts items whose id doesn't exist yet. Returns the ones that were new. */
  addInboxItemsIfNew(uid: string, items: InboxItem[]): Promise<InboxItem[]>;
  /** Which of these item ids are already stored. */
  existingInboxIds(uid: string, ids: string[]): Promise<Set<string>>;
  listInbox(uid: string, opts: { account?: GmailAccount; kinds?: InboxKind[]; visibleOnly?: boolean; since?: string; limit?: number }): Promise<InboxItem[]>;
  markInboxDone(uid: string, id: string, done: boolean): Promise<boolean>;
  /** Updates stored fields of one item (classification retries, read state). */
  updateInboxItem(uid: string, id: string, patch: Partial<Omit<InboxItem, "id">> & { retry?: boolean | undefined }): Promise<void>;
  getInboxSync(uid: string, account: GmailAccount): Promise<InboxSyncState | null>;
  setInboxSync(uid: string, account: GmailAccount, s: InboxSyncState): Promise<void>;
  /** Latest AI spend per day; later emails on the same day replace earlier ones. */
  setJobberSpend(uid: string, date: string, usd: number, receivedAt: string): Promise<void>;
  getJobberSpend(uid: string, from: string, to: string): Promise<{ date: string; usd: number }[]>;
  setJobberDigest(uid: string, d: JobberDigest): Promise<void>;
  getJobberDigest(uid: string): Promise<JobberDigest | null>;
  /** Takes a named lease for ms (true) unless someone else holds an unexpired one (false). */
  tryLease(uid: string, key: string, ms: number): Promise<boolean>;
  releaseLease(uid: string, key: string): Promise<void>;
}
