/**
 * Phone notifications through Firebase Cloud Messaging. Used for email that should notify (hiring replies,
 * startup-program decisions or actions). Bent, Jobber, alerts and bulk mail never notify (decided in classify).
 */
import type { Messaging } from "firebase-admin/messaging";
import type { Repo } from "../data/types.js";
import type { InboxItem } from "../inbox/types.js";

export type Notifier = (uid: string, items: InboxItem[]) => Promise<void>;

export function fcmNotifier(messaging: () => Messaging, repo: Repo, log: (m: string, x?: Record<string, unknown>) => void): Notifier {
  return async (uid, items) => {
    const devices = await repo.listDevices(uid);
    if (!devices.length || !items.length) return;
    const title = items.length === 1 ? items[0]!.fromName || items[0]!.from : `${items.length} emails need you`;
    const body = items.length === 1 ? items[0]!.subject : items.map((i) => i.fromName || i.from).slice(0, 4).join(", ");
    const r = await messaging().sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      notification: { title, body: body.slice(0, 180) },
      data: { open: "inbox", ...(items.length === 1 ? { item: items[0]!.id } : {}) },
      android: { priority: "high", notification: { channelId: "email", tag: items.length === 1 ? items[0]!.id : "emails" } },
    });
    // Drop tokens FCM says are gone (app uninstalled or data cleared).
    for (const [i, res] of r.responses.entries()) {
      const code = res.error?.code ?? "";
      if (/registration-token-not-registered|invalid-registration-token|invalid-argument/.test(code)) await repo.deleteDevice(uid, devices[i]!.token);
    }
    log("push sent", { items: items.length, ok: r.successCount, failed: r.failureCount });
  };
}
