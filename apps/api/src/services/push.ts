import { eq, pushSubscriptions, type AppDb } from "@chef-and-me/db";
import webpush from "web-push";

export interface PushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface PushDispatcher {
  sendToOrder(orderId: string, payload: PushNotificationPayload): Promise<number>;
  sendToBooking(bookingId: string, payload: PushNotificationPayload): Promise<number>;
  sendToAllStaff(payload: PushNotificationPayload): Promise<number>;
}

export function createPushDispatcher(db: AppDb): PushDispatcher {
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT ?? "mailto:owner@example.com";
  const configured = Boolean(pub && priv);

  if (configured && pub && priv) {
    webpush.setVapidDetails(subject, pub, priv);
  }

  async function dispatchRows(
    rows: Array<{ id: string; endpoint: string; p256dh: string; auth: string }>,
    payload: PushNotificationPayload,
  ): Promise<number> {
    if (!configured || rows.length === 0) return 0;
    let sent = 0;
    for (const sub of rows) {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          JSON.stringify(payload),
        );
        sent++;
      } catch (err: unknown) {
        const statusCode =
          typeof err === "object" && err !== null && "statusCode" in err
            ? (err as { statusCode: number }).statusCode
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          await db
            .delete(pushSubscriptions)
            .where(eq(pushSubscriptions.id, sub.id));
        }
      }
    }
    return sent;
  }

  return {
    async sendToOrder(orderId, payload) {
      const rows = await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.orderId, orderId));
      return dispatchRows(rows, payload);
    },
    async sendToBooking(bookingId, payload) {
      const rows = await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.bookingId, bookingId));
      return dispatchRows(rows, payload);
    },
    async sendToAllStaff(payload) {
      const all = await db.select().from(pushSubscriptions);
      const staffSubs = all.filter((s) => s.staffId !== null);
      return dispatchRows(staffSubs, payload);
    },
  };
}
