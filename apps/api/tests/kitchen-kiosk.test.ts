import {
  createDbConnection,
  eq,
  orders,
  runMigrations,
  seedDatabase,
  type DbConnection,
} from "@chef-and-me/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { runPickupLifecycleSweep } from "../src/services/jobs.js";
import type { RealtimeEmitter } from "../src/services/outbox.js";
import type { PushDispatcher, PushNotificationPayload } from "../src/services/push.js";

function createSpies() {
  const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
  const pushes: Array<{ target: string; payload: PushNotificationPayload }> = [];

  const emitter: RealtimeEmitter = {
    to(room: string) {
      return {
        emit(event: string, payload: unknown) {
          emitted.push({ room, event, payload });
        },
      };
    },
  };

  const push: PushDispatcher = {
    async sendToOrder(orderId, payload) {
      pushes.push({ target: `order:${orderId}`, payload });
      return 1;
    },
    async sendToBooking(bookingId, payload) {
      pushes.push({ target: `booking:${bookingId}`, payload });
      return 1;
    },
    async sendToAllStaff(payload) {
      pushes.push({ target: "staff", payload });
      return 1;
    },
  };

  return { emitter, emitted, push, pushes };
}

describe("chef kds, kiosk qr scanner, 1hr expiry, break mode & reports", () => {
  let conn: DbConnection;

  beforeEach(async () => {
    conn = await createDbConnection("pglite://memory");
    await runMigrations(conn);
  });

  afterEach(async () => {
    await conn.close();
  });

  it("runs Start -> Finish -> Kiosk QR scan -> Green Tick & blocks KIOSK from chef routes", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter, emitted, push, pushes } = createSpies();
    const { app } = await buildApp({ db: conn.db, emitter, push });

    const chefLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "2222", role: "CHEF" },
    });
    const chefToken = chefLogin.json().token as string;

    const kioskLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "3333", role: "KIOSK" },
    });
    const kioskToken = kioskLogin.json().token as string;

    // Locked-down KIOSK token cannot access chef KDS or settings
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/kitchen/orders",
          headers: { authorization: `Bearer ${kioskToken}` },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/settings",
          headers: { authorization: `Bearer ${kioskToken}` },
        })
      ).statusCode,
    ).toBe(403);

    // Customer checks out and auto-pays
    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;
    const checkoutRes = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-kds-1" },
      payload: {
        orderType: "PICKUP_ONLY",
        allergyTags: ["GLUTEN"],
        items: [{ menuItemId: pizzaId, qty: 1, modifierIds: [] }],
      },
    });
    const { order, payment } = checkoutRes.json();
    await app.inject({
      method: "POST",
      url: "/api/dev/simulate-payment",
      payload: { providerPaymentId: payment.providerPaymentId },
    });

    // Chef gets orders & replays missed events
    const kdsList = await app.inject({
      method: "GET",
      url: "/api/kitchen/orders?since=0",
      headers: { authorization: `Bearer ${chefToken}` },
    });
    expect(kdsList.statusCode).toBe(200);
    expect(kdsList.json().orders).toHaveLength(1);
    expect(kdsList.json().chefDeviceCount).toBe(1);

    // Chef clicks Start Order
    const startRes = await app.inject({
      method: "POST",
      url: `/api/kitchen/orders/${order.id}/start`,
      headers: { authorization: `Bearer ${chefToken}` },
    });
    expect(startRes.statusCode).toBe(200);
    expect(startRes.json().status).toBe("PREPARING");

    // Chef clicks Finish Order -> unlocks 1-hour Pickup QR + sends ready push
    const finishRes = await app.inject({
      method: "POST",
      url: `/api/kitchen/orders/${order.id}/finish`,
      headers: { authorization: `Bearer ${chefToken}` },
    });
    expect(finishRes.statusCode).toBe(200);
    const { pickupQrToken } = finishRes.json();
    expect(pickupQrToken).toMatch(/^pk_/);
    expect(
      pushes.some(
        (p) =>
          p.target === `order:${order.id}` &&
          p.payload.body.includes("Show your Pickup QR"),
      ),
    ).toBe(true);

    // Customer fetches order status and sees Pickup QR
    const custOrderRes = await app.inject({
      method: "GET",
      url: `/api/orders/${order.id}?token=${order.customerToken}`,
    });
    expect(custOrderRes.statusCode).toBe(200);
    expect(custOrderRes.json().order.pickupQrToken).toBe(pickupQrToken);

    // Kiosk scans the Pickup QR -> flashes Green Tick to chef & marks PICKED_UP
    const scanRes = await app.inject({
      method: "POST",
      url: "/api/kiosk/verify-pickup-qr",
      headers: { authorization: `Bearer ${kioskToken}` },
      payload: { qrToken: pickupQrToken },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().paymentVerified).toBe(true);
    expect(scanRes.json().order.items[0].name).toBe("Margherita Pizza");
    expect(
      emitted.some(
        (e) => e.room === "kitchen" && e.event === "order:pickup_verified",
      ),
    ).toBe(true);

    // Re-scanning same QR must fail (already picked up)
    const rescanRes = await app.inject({
      method: "POST",
      url: "/api/kiosk/verify-pickup-qr",
      headers: { authorization: `Bearer ${kioskToken}` },
      payload: { qrToken: pickupQrToken },
    });
    expect(rescanRes.statusCode).toBe(409);

    // Daily CSV report includes revenue & paid order count
    const csvRes = await app.inject({
      method: "GET",
      url: "/api/reports/daily?format=csv",
      headers: { authorization: `Bearer ${chefToken}` },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers["content-type"]).toContain("text/csv");
    expect(csvRes.body).toContain("Picked Up Orders,1,orders");

    await app.close();
  });

  it("sends 45-min pickup reminder, expires QR after 1 hour, and enforces chef break mode", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter, push, pushes } = createSpies();
    const { app } = await buildApp({ db: conn.db, emitter, push });

    const chefLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "2222", role: "CHEF" },
    });
    const chefToken = chefLogin.json().token as string;
    const kioskLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { pin: "3333", role: "KIOSK" },
    });
    const kioskToken = kioskLogin.json().token as string;

    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;
    const checkoutRes = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-qr-exp" },
      payload: {
        orderType: "PICKUP_ONLY",
        items: [{ menuItemId: pizzaId, qty: 1, modifierIds: [] }],
      },
    });
    const { order, payment } = checkoutRes.json();
    await app.inject({
      method: "POST",
      url: "/api/dev/simulate-payment",
      payload: { providerPaymentId: payment.providerPaymentId },
    });
    await app.inject({
      method: "POST",
      url: `/api/kitchen/orders/${order.id}/start`,
      headers: { authorization: `Bearer ${chefToken}` },
    });
    const finishRes = await app.inject({
      method: "POST",
      url: `/api/kitchen/orders/${order.id}/finish`,
      headers: { authorization: `Bearer ${chefToken}` },
    });
    const { pickupQrToken, readyAt } = finishRes.json();
    const readyDate = new Date(readyAt as string);

    // At +46 minutes, 45-min reminder fires
    const sweep46 = await runPickupLifecycleSweep({
      db: conn.db,
      getEmitter: () => emitter,
      push,
      now: new Date(readyDate.getTime() + 46 * 60_000),
    });
    expect(sweep46.reminded).toBe(1);
    expect(
      pushes.some((p) => p.payload.body.includes("expires in 15 minutes")),
    ).toBe(true);

    // At +61 minutes, verify-pickup-qr rejects with 410 Gone
    await conn.db
      .update(orders)
      .set({ pickupQrExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(orders.id, order.id));

    const expiredScan = await app.inject({
      method: "POST",
      url: "/api/kiosk/verify-pickup-qr",
      headers: { authorization: `Bearer ${kioskToken}` },
      payload: { qrToken: pickupQrToken },
    });
    expect(expiredScan.statusCode).toBe(410);

    // Chef takes a break -> new customer checkout blocked with 403
    const breakRes = await app.inject({
      method: "POST",
      url: "/api/kitchen/break",
      headers: { authorization: `Bearer ${chefToken}` },
      payload: { kitchenStatus: "ON_BREAK" },
    });
    expect(breakRes.statusCode).toBe(200);

    const blockedCheckout = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-on-break" },
      payload: {
        orderType: "PICKUP_ONLY",
        items: [{ menuItemId: pizzaId, qty: 1, modifierIds: [] }],
      },
    });
    expect(blockedCheckout.statusCode).toBe(403);
    expect(blockedCheckout.json().kitchenStatus).toBe("ON_BREAK");

    await app.close();
  });
});
