/**
 * Read-only Gmail client for OPay transaction emails.
 * The OAuth client and refresh token come from Secret Manager (mounted as env vars on Cloud Run).
 */
export interface GmailCreds {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface MailMessage {
  id: string;
  internalDate: number; // epoch ms
  from: string;
  subject: string;
  /** Plain text: the HTML part with tags removed, or the text/plain part if there is no HTML. */
  text: string;
  threadId?: string;
  /** Has a List-Unsubscribe header (newsletters, alerts, marketing). */
  bulk?: boolean;
  html?: string;
  /** Files attached to the email (fetch the bytes with attachment()). */
  attachments?: { attachmentId: string; filename: string; mimeType: string; size: number }[];
}

export class GmailAuthError extends Error {}
export class GmailHttpError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Linked inboxes. OPay emails arrive in "personal". */
export const GMAIL_ACCOUNTS = ["personal", "work"] as const;
export type GmailAccount = (typeof GMAIL_ACCOUNTS)[number];

/** Credentials per linked inbox, from GMAIL_OAUTH_CLIENT and GMAIL_TOKEN_PERSONAL / GMAIL_TOKEN_WORK. */
export function gmailAccountsFromEnv(env: NodeJS.ProcessEnv = process.env): Partial<Record<GmailAccount, GmailCreds>> {
  if (!env.GMAIL_OAUTH_CLIENT) return {};
  const c = JSON.parse(env.GMAIL_OAUTH_CLIENT) as { client_id: string; client_secret: string };
  const out: Partial<Record<GmailAccount, GmailCreds>> = {};
  for (const a of GMAIL_ACCOUNTS) {
    const token = env[`GMAIL_TOKEN_${a.toUpperCase()}`] ?? (a === "personal" ? env.GMAIL_REFRESH_TOKEN : undefined);
    if (token?.trim()) out[a] = { clientId: c.client_id, clientSecret: c.client_secret, refreshToken: token.trim() };
  }
  return out;
}

/** The personal inbox (where OPay emails arrive), if linked. */
export function gmailCredsFromEnv(env: NodeJS.ProcessEnv = process.env): GmailCreds | undefined {
  return gmailAccountsFromEnv(env).personal;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|td|th|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8358;|&#x20a6;/gi, "₦").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

interface Part { mimeType?: string; filename?: string; body?: { data?: string; attachmentId?: string; size?: number }; parts?: Part[]; headers?: { name: string; value: string }[] }

export interface MailAttachment { attachmentId: string; filename: string; mimeType: string; size: number }

function findAttachments(p: Part, out: MailAttachment[] = []): MailAttachment[] {
  if (p.filename && p.body?.attachmentId) {
    out.push({ attachmentId: p.body.attachmentId, filename: p.filename, mimeType: p.mimeType ?? "application/octet-stream", size: p.body.size ?? 0 });
  }
  for (const c of p.parts ?? []) findAttachments(c, out);
  return out;
}

function findPart(p: Part, mime: string): string | undefined {
  if (p.mimeType === mime && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  for (const c of p.parts ?? []) { const r = findPart(c, mime); if (r) return r; }
  return undefined;
}

export class GmailClient {
  private token: { value: string; expires: number } | undefined;

  private readonly fetchFn: typeof fetch;

  constructor(private readonly creds: GmailCreds, fetchFn: typeof fetch = fetch) {
    // Retry connection failures (timeouts, resets) up to 3 times; HTTP errors are handled by callers.
    this.fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await fetchFn(input, { ...init, signal: AbortSignal.timeout(30_000) });
        } catch (err) {
          if (attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        }
      }
    }) as typeof fetch;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const r = await this.fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, refresh_token: this.creds.refreshToken, grant_type: "refresh_token" }),
    });
    const j = (await r.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!j.access_token) throw new GmailAuthError(`Gmail access failed (${j.error ?? r.status}). Re-link Gmail with scripts/link-gmail.ts.`);
    this.token = { value: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  private get(path: string, params: Record<string, string | string[]> = {}) {
    return this.request("GET", path, params);
  }

  private async request(method: "GET" | "POST", path: string, params: Record<string, string | string[]> = {}, body?: unknown) {
    const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`);
    // Arrays become repeated parameters (historyTypes=a&historyTypes=b).
    url.search = new URLSearchParams(Object.entries(params).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => [k, x]))).toString();
    for (let attempt = 0; ; attempt++) {
      const r = await this.fetchFn(url, {
        method,
        headers: { authorization: `Bearer ${await this.accessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (r.status === 401) throw new GmailAuthError("Gmail rejected the access token.");
      if (r.ok) return r.json() as Promise<any>;
      const errBody = (await r.json().catch(() => ({}))) as { error?: { message?: string; errors?: { reason?: string }[] } };
      const reason = errBody.error?.errors?.[0]?.reason ?? "";
      // Gmail signals rate limits as 429, or 403 with a rateLimitExceeded reason (quota is per minute). Back off up to ~95 s.
      if ((r.status === 429 || (r.status === 403 && /rate/i.test(reason))) && attempt < 7) {
        await new Promise((res) => setTimeout(res, 1000 * 2 ** Math.min(attempt, 5)));
        continue;
      }
      throw new GmailHttpError(`Gmail ${path}: HTTP ${r.status} ${reason} ${errBody.error?.message ?? ""}`.trim(), r.status);
    }
  }

  /** Starts (or renews) push notifications for new inbox mail to a Pub/Sub topic. Lasts 7 days. */
  async watch(topicName: string): Promise<{ historyId: string; expiration: string }> {
    const j = await this.request("POST", "watch", {}, { topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" });
    return { historyId: String(j.historyId), expiration: new Date(Number(j.expiration)).toISOString() };
  }

  /**
   * What changed since startHistoryId: whether a message arrived in the inbox, and which messages were read,
   * marked unread, archived or moved back (so read state is checked for those alone, not every open item).
   * Throws GmailHttpError 404 if the id is too old (then do a full sync).
   */
  async historyAdded(startHistoryId: string): Promise<{ added: boolean; historyId: string; changed: string[] }> {
    let latest = startHistoryId;
    let pageToken: string | undefined;
    const changed = new Set<string>();
    type Msg = { id?: string; labelIds?: string[] };
    type Rec = { messagesAdded?: { message?: Msg }[]; labelsAdded?: { message?: Msg; labelIds?: string[] }[]; labelsRemoved?: { message?: Msg; labelIds?: string[] }[] };
    do {
      const j = await this.get("history", { startHistoryId, historyTypes: ["messageAdded", "labelAdded", "labelRemoved"], maxResults: "500", ...(pageToken ? { pageToken } : {}) });
      if (j.historyId) latest = String(j.historyId);
      for (const h of (j.history ?? []) as Rec[]) {
        // Sent mail and drafts also add messages; only mail landing in the inbox counts (no labels listed: assume it does).
        if (h.messagesAdded?.some((a) => !a.message?.labelIds || a.message.labelIds.includes("INBOX"))) return { added: true, historyId: latest, changed: [] };
        for (const c of [...(h.labelsAdded ?? []), ...(h.labelsRemoved ?? [])]) {
          if (c.message?.id && c.labelIds?.some((l) => l === "INBOX" || l === "UNREAD")) changed.add(c.message.id);
        }
      }
      pageToken = j.nextPageToken;
    } while (pageToken);
    return { added: false, historyId: latest, changed: [...changed] };
  }

  /** Gmail labels on one message (e.g. INBOX, UNREAD). Empty if the message is gone. */
  async labels(id: string): Promise<string[]> {
    try {
      return ((await this.get(`messages/${id}`, { format: "minimal" })).labelIds ?? []) as string[];
    } catch (err) {
      if (err instanceof GmailHttpError && err.status === 404) return [];
      throw err;
    }
  }

  /** The inbox's own address. */
  async address(): Promise<string> {
    return String((await this.get("profile")).emailAddress ?? "");
  }

  /** Message ids matching a Gmail search, newest first, up to `max`. */
  async search(q: string, max = 500): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const j = await this.get("messages", { q, maxResults: "100", ...(pageToken ? { pageToken } : {}) });
      for (const m of j.messages ?? []) ids.push(m.id);
      pageToken = j.nextPageToken;
    } while (pageToken && ids.length < max);
    return ids.slice(0, max);
  }

  async message(id: string): Promise<MailMessage> {
    const j = await this.get(`messages/${id}`, { format: "full" });
    const headers: { name: string; value: string }[] = j.payload?.headers ?? [];
    const h = (n: string) => headers.find((x) => x.name.toLowerCase() === n)?.value ?? "";
    const plain = findPart(j.payload, "text/plain");
    const html = findPart(j.payload, "text/html");
    // Prefer the HTML part: OPay's text/plain part stops before the transaction details.
    const text = html ? htmlToText(html) : (plain ?? "").trim();
    const attachments = findAttachments(j.payload ?? {});
    return {
      id, threadId: j.threadId, internalDate: Number(j.internalDate), from: h("from"), subject: h("subject"), text, bulk: Boolean(h("list-unsubscribe")),
      ...(html ? { html } : {}), ...(attachments.length ? { attachments } : {}),
    };
  }

  /** One attachment's bytes. */
  async attachment(messageId: string, attachmentId: string): Promise<Uint8Array> {
    const j = await this.get(`messages/${messageId}/attachments/${attachmentId}`);
    return new Uint8Array(Buffer.from(String(j.data ?? ""), "base64url"));
  }
}
