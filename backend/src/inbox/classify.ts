/**
 * Sorting emails into InboxKinds. Rules first (exact, free); the model only sees what rules can't place,
 * and never bulk mail (newsletters, job alerts, notifications with an unsubscribe header).
 */
import type { GmailAccount } from "../finance/gmail.js";
import type { InboxKind } from "./types.js";

export interface MailForInbox {
  id: string;
  threadId?: string;
  internalDate: number;
  from: string; // full header, e.g. "Jobber <jobber@ichaka.com.ng>"
  subject: string;
  text: string;
  /** Has a List-Unsubscribe header (newsletters, alerts, marketing). */
  bulk: boolean;
  /** Raw HTML, for link extraction. */
  html?: string;
}

export interface Classified {
  kind: InboxKind;
  visible: boolean;
  notify: boolean;
  summary: string;
  data?: Record<string, unknown>;
}

export const addressOf = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
export const nameOf = (from: string) => (/^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? addressOf(from)).trim();

const OWNER_ADDRESSES = ["ikennaexcel21@gmail.com", "ichaka@bent.com.ng"];
const NOREPLY = /(^|[.\-_])(no-?reply|noreply|donotreply|do-not-reply|notifications?|alerts?|mailer-daemon|bounce|info|news|hello|team|support)@/i;

/** Startup programs, credits, accelerators and investors seen so far (work inbox). The model adds new ones. */
export const STARTUP_SENDERS = /@(startups\.aws|aws\.amazon\.com|nvidia\.com|ramp\.com|clowdey\.ai|boardy\.ai|ycombinator\.com|techstars\.com|antler\.co|microsoft\.com|startups\.google\.com)$|^(cloudstartupsupport-noreply|googledev-noreply|startups-noreply)@google\.com$/i;
/** A decision or a request for action from a program or investor. */
export const ACTION_OR_DECISION = /\b(action required|approved|approval|accepted|declined|rejected|unfortunately|congratulations|decision|next steps?|interview|invit(e|ation)|deadline|complete your|verify|submit|offer)\b/i;

const JOBBER = "jobber@ichaka.com.ng";

export function jobberSpend(subject: string): number | undefined {
  const m = /^Jobber · \d+ problems? · \$([\d,]+(?:\.\d+)?) today$/i.exec(subject.trim());
  return m ? Number(m[1]!.replace(/,/g, "")) : undefined;
}

export function jobberDigest(subject: string, html?: string): { jobs: number; opportunities: number; url?: string } | undefined {
  if (/^\[test\]/i.test(subject)) return undefined;
  const m = /^(\d+) jobs?(?: \+ (\d+) opportunit(?:y|ies))? to apply for\b/i.exec(subject.trim());
  if (!m) return undefined;
  const href = html ? /href="(https:\/\/jobber\.[^"#]+)/i.exec(html)?.[1]?.replace(/&amp;/g, "&") : undefined;
  return { jobs: Number(m[1]), opportunities: Number(m[2] ?? 0), ...(href ? { url: href } : {}) };
}

export function bentJoinRequest(subject: string, text: string): Record<string, unknown> | undefined {
  const s = /^New join request waiting \(score (\d{1,3})\/100\)$/i.exec(subject.trim());
  if (!s) return undefined;
  const rec = /Recommendation\s*\n\s*([a-z_ ]+?)\s*\n/i.exec(text)?.[1]?.trim().toLowerCase();
  const flags = /Flag codes\s*\n\s*([a-z_, ]+?)\s*\n/i.exec(text)?.[1]?.split(",").map((x) => x.trim()).filter(Boolean);
  const link = /copy this link:\s*\n\s*(https:\/\/\S+)/i.exec(text)?.[1];
  return { score: Number(s[1]), ...(rec ? { recommendation: rec } : {}), ...(flags?.length ? { flags } : {}), ...(link ? { url: link } : {}) };
}

/** Rules. Returns undefined when the model should decide. */
export function classifyByRule(account: GmailAccount, m: MailForInbox): Classified | undefined {
  const from = addressOf(m.from);
  const subj = m.subject.trim();

  if (account === "personal" && from === JOBBER) {
    const usd = jobberSpend(subj);
    if (usd !== undefined) return { kind: "jobber_status", visible: false, notify: false, summary: `Jobber AI spend $${usd.toFixed(2)} today`, data: { usd } };
    const d = jobberDigest(subj, m.html);
    if (d) return { kind: "jobber_digest", visible: false, notify: false, summary: `${d.jobs + d.opportunities} jobs to apply for`, data: d };
    return { kind: "jobber_alert", visible: false, notify: false, summary: subj };
  }
  if (/@opay-nigeria\.com$/.test(from)) return { kind: "opay", visible: false, notify: false, summary: subj };

  if (account === "work") {
    const jr = bentJoinRequest(subj, m.text);
    if (jr && OWNER_ADDRESSES.includes(from)) {
      return { kind: "bent_join_request", visible: true, notify: false, summary: `Join request, score ${jr.score}/100${jr.recommendation ? `, ${jr.recommendation}` : ""}`, data: jr };
    }
    if (/^re:\s*your bent application/i.test(subj) && !OWNER_ADDRESSES.includes(from)) {
      return { kind: "bent_application", visible: true, notify: false, summary: `${nameOf(m.from)} replied about their Bent application` };
    }
    if (from === "alerting-noreply@google.com" || /amazonses\.com$/.test(from) || /@notify\.cloudflare\.com$/.test(from) || /^mailer-daemon@/.test(from)) {
      return { kind: "noise", visible: false, notify: false, summary: subj };
    }
    if (STARTUP_SENDERS.test(from)) {
      const person = !NOREPLY.test(from);
      const act = ACTION_OR_DECISION.test(subj) || (person && /^re:/i.test(subj));
      return { kind: "startup_program", visible: true, notify: act, summary: `${nameOf(m.from)}: ${subj}`, data: { actionOrDecision: act } };
    }
  }

  // Bulk mail (job alerts, newsletters, product updates) is never a hiring reply or a program decision worth a buzz.
  if (m.bulk) return { kind: "noise", visible: true, notify: false, summary: `${nameOf(m.from)}: ${subj}` };
  return undefined;
}

/** What the model may answer for each inbox. */
export const MODEL_KINDS: Record<GmailAccount, InboxKind[]> = {
  personal: ["hiring_reply", "other"],
  work: ["startup_program", "other"],
};

export interface ModelVerdict { kind: InboxKind; actionNeeded: boolean; summary: string }

export function fromModel(account: GmailAccount, m: MailForInbox, v: ModelVerdict | undefined): Classified {
  const kind = v && MODEL_KINDS[account].includes(v.kind) ? v.kind : "other";
  const notify = kind === "hiring_reply" || (kind === "startup_program" && Boolean(v?.actionNeeded));
  return { kind, visible: true, notify, summary: (v?.summary || `${nameOf(m.from)}: ${m.subject}`).slice(0, 160), data: kind === "startup_program" ? { actionOrDecision: Boolean(v?.actionNeeded) } : undefined };
}

export function modelPrompt(account: GmailAccount, m: MailForInbox): string {
  const kinds = account === "personal"
    ? `"hiring_reply" = a real reply from an employer or recruiter about a job the owner applied to (interview invite, assessment, offer, rejection, questions). NOT job alerts, job-board newsletters or "jobs you may like".`
    : `"startup_program" = about the owner's startup Bent applying to a program, accelerator, investor, grant or cloud-credits scheme (AWS, NVIDIA, Google, Y Combinator, VCs...).`;
  return [
    `Classify one email for the owner's ${account} inbox. Answer with JSON only: {"kind": ${MODEL_KINDS[account].map((k) => `"${k}"`).join(" | ")}, "action_needed": true|false, "summary": "<= 15 words"}.`,
    kinds,
    `"other" = anything else.`,
    `action_needed = the email asks the owner to do something or gives a decision.`,
    "",
    `From: ${m.from}`,
    `Subject: ${m.subject}`,
    "",
    m.text.slice(0, 1500),
  ].join("\n");
}

export function parseVerdict(text: string): ModelVerdict | undefined {
  const s = text.replace(/<(think|reasoning)>[\s\S]*?<\/\1>/gi, "");
  const j = /\{[\s\S]*\}/.exec(s)?.[0];
  if (!j) return undefined;
  try {
    const o = JSON.parse(j) as { kind?: string; action_needed?: boolean; summary?: string };
    return { kind: (o.kind ?? "other") as InboxKind, actionNeeded: Boolean(o.action_needed), summary: String(o.summary ?? "") };
  } catch {
    return undefined;
  }
}
