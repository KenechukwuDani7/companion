/**
 * Read-only link to Jobber (the owner's job-matching service). Its Worker's /companion/v1 feed returns, for the
 * owner's own Jobber account only: the open matched jobs and the cold email page (outreach contacts: hiring
 * managers, recruiters, company inboxes, with drafts and status). AI spend is the one figure for all of Jobber.
 * Cold email contacts are a separate list; they aren't tied to the matched jobs.
 */
export interface JobberJob {
  job_id: string; day: string; title: string; company: string; location?: string; url?: string; source?: string;
  score?: number; deadline?: string | null; status?: string; kind?: string; acted_at?: string | null;
}
/** A person on the owner's cold email page (outreach contact). Not tied to a specific job. */
export interface JobberContact {
  id: string; name: string; title?: string; company?: string; company_url?: string; profile_url?: string; location?: string;
  email?: string | null; email_status?: string; email_source_url?: string | null; reason?: string; keywords?: string;
  news_title?: string | null; news_url?: string | null; news_date?: string | null;
  status?: string; subject?: string | null; body?: string | null; notes?: string | null;
  contacted_at?: string | null; follow_up_at?: string | null; discovered_at?: string; updated_at?: string;
}
export interface JobberFeed {
  generated_at: string;
  jobs: JobberJob[];
  contacts: JobberContact[];
  ai_spend: { today_usd: number; yesterday_usd: number; utc_day: string; updated_at: string | null };
}

export type JobberClient = () => Promise<JobberFeed>;

const TTL_MS = 5 * 60_000;

export function jobberClient(url: string, token: string, fetchFn: typeof fetch = fetch): JobberClient {
  let cache: { at: number; feed: JobberFeed } | undefined;
  return async () => {
    if (cache && Date.now() - cache.at < TTL_MS) return cache.feed;
    const r = await fetchFn(`${url.replace(/\/$/, "")}/companion/v1`, {
      // workers.dev rejects some default client user agents.
      headers: { authorization: `Bearer ${token}`, "user-agent": "Mozilla/5.0 (Companion)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(`Jobber returned HTTP ${r.status}`);
    const feed = (await r.json()) as JobberFeed;
    cache = { at: Date.now(), feed };
    return feed;
  };
}

/** "Acme Ltd." and "ACME" match. */
export const companyKey = (s?: string) =>
  (s ?? "").toLowerCase().replace(/\b(ltd|limited|inc|llc|plc|co|corp|corporation|group|nigeria|ng|the)\b/g, "").replace(/[^a-z0-9]/g, "");

/** Cold email contacts at the same company as a job, if any (rare: the two lists are built separately). */
export function contactsFor(feed: JobberFeed, company: string): JobberContact[] {
  const k = companyKey(company);
  return k ? feed.contacts.filter((c) => companyKey(c.company) === k) : [];
}

/** Named people vs company inboxes ("Hiring team"), as the cold email page treats them. */
export const isCompanyInbox = (c: JobberContact) => c.email_status === "company_source";
