import {
  createDbConnection,
  eq,
  ingredients,
  menuItems,
  orders,
  restaurantSettings,
  runMigrations,
  seatBookings,
  seedDatabase,
  tables,
  type DbConnection,
} from "@chef-and-me/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import {
  runHoldExpirySweep,
  runLateAndNoShowSweep,
  runVacancyTimeoutSweep,
} from "../src/services/jobs.js";
import type { RealtimeEmitter } from "../src/services/outbox.js";
import { signWebhookPayload } from "../src/services/payment-provider.js";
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

describe("checkout, payments, bookings, nfc & camera flows", () => {
  let conn: DbConnection;

  beforeEach(async () => {
    conn = await createDbConnection("pglite://memory");
    await runMigrations(conn);
  });

  afterEach(async () => {
    await conn.close();
  });

  it("supports idempotent checkout, signed webhook confirmation, and duplicate webhook safety", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter, emitted, push } = createSpies();
    const { app } = await buildApp({ db: conn.db, emitter, push });

    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;
    const modId = seed.modifierIds["Extra Mozzarella"]!;

    const payload = {
      orderType: "PICKUP_ONLY",
      allergyTags: ["DAIRY"],
      notes: "well done",
      items: [{ menuItemId: pizzaId, qty: 2, modifierIds: [modId] }],
    };

    const res1 = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-check-1" },
      payload,
    });
    expect(res1.statusCode).toBe(201);
    const body1 = res1.json();
    expect(body1.order.status).toBe("PENDING_PAYMENT");
    // 2 * (24900 + 4900) = 59600, +5% GST (2980) = 62580
    expect(body1.order.subtotalPaise).toBe(59600);
    expect(body1.order.taxPaise).toBe(2980);
    expect(body1.order.totalPaise).toBe(62580);

    // Retrying with same Idempotency-Key returns same order
    const res2 = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-check-1" },
      payload,
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().idempotent).toBe(true);
    expect(res2.json().order.id).toBe(body1.order.id);

    // Send signed webhook confirmation twice
    const webhookBody = JSON.stringify({
      providerPaymentId: body1.payment.providerPaymentId,
      status: "CONFIRMED",
      amountPaise: body1.order.totalPaise,
    });
    const sig = signWebhookPayload(webhookBody);

    const wh1 = await app.inject({
      method: "POST",
      url: "/api/webhooks/payment",
      headers: {
        "content-type": "application/json",
        "x-webhook-signature": sig,
      },
      payload: webhookBody,
    });
    expect(wh1.statusCode).toBe(200);
    expect(wh1.json().result).toBe("ORDER_PAID");

    const wh2 = await app.inject({
      method: "POST",
      url: "/api/webhooks/payment",
      headers: {
        "content-type": "application/json",
        "x-webhook-signature": sig,
      },
      payload: webhookBody,
    });
    expect(wh2.statusCode).toBe(200);
    expect(wh2.json().result).toBe("IDEMPOTENT");

    // Verify Pizza Dough decreased by 2 (from 20 -> 18) only once!
    const [dough] = await conn.db
      .select()
      .from(ingredients)
      .where(eq(ingredients.id, seed.ingredientIds["Pizza Dough"]!));
    expect(Number(dough?.stockQty)).toBe(18);

    // Verify kitchen received order:new with allergy-first speechText
    const newOrderEvt = emitted.find(
      (e) => e.room === "kitchen" && e.event === "order:new",
    );
    expect(newOrderEvt).toBeDefined();
    expect(
      (newOrderEvt?.payload as { speechText: string }).speechText.startsWith(
        "Allergy alert: dairy!",
      ),
    ).toBe(true);

    await app.close();
  });

  it("expires unpaid holds and marks late payment REFUND_REQUIRED if last stock was taken", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter, push } = createSpies();
    const { app } = await buildApp({ db: conn.db, emitter, push });

    const doughId = seed.ingredientIds["Pizza Dough"]!;
    const pizzaId = seed.menuItemIds["Margherita Pizza"]!;

    // Only 1 Pizza Dough left
    await conn.db
      .update(ingredients)
      .set({ stockQty: "1.000" })
      .where(eq(ingredients.id, doughId));

    // Customer A starts checkout
    const resA = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-cust-a" },
      payload: {
        orderType: "PICKUP_ONLY",
        items: [{ menuItemId: pizzaId, qty: 1, modifierIds: [] }],
      },
    });
    expect(resA.statusCode).toBe(201);
    const orderA = resA.json();

    // Sweep 10 minutes into the future -> expires Customer A's hold
    const expiredCount = await runHoldExpirySweep({
      db: conn.db,
      getEmitter: () => emitter,
      push,
      now: new Date(Date.now() + 10 * 60_000),
    });
    expect(expiredCount).toBe(1);

    // Pizza should now be available again!
    const [pizzaAfterExpiry] = await conn.db
      .select()
      .from(menuItems)
      .where(eq(menuItems.id, pizzaId));
    expect(pizzaAfterExpiry?.isAvailable).toBe(true);

    // Customer B buys & pays for the last pizza
    const resB = await app.inject({
      method: "POST",
      url: "/api/checkout",
      headers: { "idempotency-key": "idem-cust-b" },
      payload: {
        orderType: "PICKUP_ONLY",
        items: [{ menuItemId: pizzaId, qty: 1, modifierIds: [] }],
      },
    });
    expect(resB.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: "/api/dev/simulate-payment",
      payload: { providerPaymentId: resB.json().payment.providerPaymentId },
    });

    // Now Customer A's late webhook arrives -> must mark REFUND_REQUIRED
    const latePay = await app.inject({
      method: "POST",
      url: "/api/dev/simulate-payment",
      payload: { providerPaymentId: orderA.payment.providerPaymentId },
    });
    expect(latePay.statusCode).toBe(200);
    expect(latePay.json().result).toBe("REFUND_REQUIRED");

    const [orderARow] = await conn.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderA.order.id));
    expect(orderARow?.status).toBe("REFUND_REQUIRED");

    await app.close();
  });

  it("enforces double-booking lock, late-hold fee extension, NFC toggle & camera vacancy precaution", async () => {
    const seed = await seedDatabase(conn.db);
    const { emitter, emitted, push, pushes } = createSpies();
    const { app } = await buildApp({ db: conn.db, emitter, push });

    const table1Id = seed.tableIds["Table 1"]!;
    const table2Id = seed.tableIds["Table 2"]!;
    const start6pm = new Date("2026-12-20T12:30:00.000Z"); // 6:00 PM IST

    // Book Table 1
    const bkRes = await app.inject({
      method: "POST",
      url: "/api/bookings",
      payload: {
        tableId: table1Id,
        startTime: start6pm.toISOString(),
        partySize: 2,
        customerName: "Asha",
        customerPhone: "9876543210",
      },
    });
    expect(bkRes.statusCode).toBe(201);
    const booking1 = bkRes.json().booking;

    // Overlapping booking on Table 1 fails 409
    const overlapRes = await app.inject({
      method: "POST",
      url: "/api/bookings",
      payload: {
        tableId: table1Id,
        startTime: new Date(start6pm.getTime() + 20 * 60_000).toISOString(),
        partySize: 2,
        customerName: "Vikram",
        customerPhone: "9876543211",
      },
    });
    expect(overlapRes.statusCode).toBe(409);

    // At 6:15 PM (start + 15m), Late Warning fires
    const sweep1 = await runLateAndNoShowSweep({
      db: conn.db,
      getEmitter: () => emitter,
      push,
      now: new Date(start6pm.getTime() + 15 * 60_000),
    });
    expect(sweep1.warned).toBe(1);
    expect(pushes.some((p) => p.target === `booking:${booking1.id}`)).toBe(true);

    // Customer pays Late-Hold Fee -> extends booking back to CONFIRMED
    const feeRes = await app.inject({
      method: "POST",
      url: `/api/bookings/${booking1.id}/pay-late-fee`,
      payload: { bookingToken: booking1.bookingToken },
    });
    expect(feeRes.statusCode).toBe(200);
    await app.inject({
      method: "POST",
      url: "/api/dev/simulate-payment",
      payload: { providerPaymentId: feeRes.json().payment.providerPaymentId },
    });

    const [extendedBk] = await conn.db
      .select()
      .from(seatBookings)
      .where(eq(seatBookings.id, booking1.id));
    expect(extendedBk?.status).toBe("CONFIRMED");
    expect(extendedBk?.lateFeePaidAt).not.toBeNull();

    // NFC tap arrival flips Table 1 -> OCCUPIED
    const [t1Row] = await conn.db
      .select()
      .from(tables)
      .where(eq(tables.id, table1Id));
    const tapIn = await app.inject({
      method: "POST",
      url: `/api/tables/${table1Id}/nfc-tap`,
      payload: { nfcToken: t1Row!.nfcToken, bookingId: booking1.id },
    });
    expect(tapIn.statusCode).toBe(200);
    expect(tapIn.json().status).toBe("OCCUPIED");

    // Enable camera detection and report 0 persons for 95s -> triggers precaution prompt
    await conn.db
      .update(restaurantSettings)
      .set({ cameraDetectionEnabled: true })
      .where(eq(restaurantSettings.id, 1));

    const camRes = await app.inject({
      method: "POST",
      url: "/api/internal/camera/table-vacant",
      headers: {
        "x-internal-secret": "dev-camera-secret-change-in-production",
      },
      payload: { tableId: table1Id, emptySeconds: 95, personCount: 0 },
    });
    expect(camRes.statusCode).toBe(200);
    expect(camRes.json().prompted).toBe(true);

    const roisRes = await app.inject({
      method: "GET",
      url: "/api/internal/camera/rois",
      headers: {
        "x-internal-secret": "dev-camera-secret-change-in-production",
      },
    });
    expect(roisRes.statusCode).toBe(200);
    expect(roisRes.json().cameraDetectionEnabled).toBe(true);
    expect(roisRes.json().tables).toHaveLength(4);
    expect(
      emitted.some((e) => e.event === "booking:vacancy_check"),
    ).toBe(true);

    // Customer taps "Just stepped away" (washroom) -> keeps table OCCUPIED
    const washroomRes = await app.inject({
      method: "POST",
      url: `/api/bookings/${booking1.id}/vacancy-response`,
      payload: {
        action: "STEPPED_AWAY",
        bookingToken: booking1.bookingToken,
      },
    });
    expect(washroomRes.statusCode).toBe(200);
    expect(washroomRes.json().kind).toBe("KEPT");

    // Vacancy timeout sweep shouldn't release while paused!
    const releasedWhilePaused = await runVacancyTimeoutSweep({
      db: conn.db,
      getEmitter: () => emitter,
      push,
      now: new Date(Date.now() + 2 * 60_000),
    });
    expect(releasedWhilePaused).toBe(0);

    // NFC tap on departure flips Table 1 -> AVAILABLE
    const tapOut = await app.inject({
      method: "POST",
      url: `/api/tables/${table1Id}/nfc-tap`,
      payload: { nfcToken: t1Row!.nfcToken },
    });
    expect(tapOut.statusCode).toBe(200);
    expect(tapOut.json().status).toBe("AVAILABLE");

    // Toggle NFC disabled -> NFC tap returns 409
    await conn.db
      .update(restaurantSettings)
      .set({ nfcEnabled: false })
      .where(eq(restaurantSettings.id, 1));
    const [t2Row] = await conn.db
      .select()
      .from(tables)
      .where(eq(tables.id, table2Id));
    const disabledNfc = await app.inject({
      method: "POST",
      url: `/api/tables/${table2Id}/nfc-tap`,
      payload: { nfcToken: t2Row!.nfcToken },
    });
    expect(disabledNfc.statusCode).toBe(409);

    // Public config reflects nfcEnabled=false and manual fallback check-in/leave works
    const pubCfg = await app.inject({ method: "GET", url: "/api/config/public" });
    expect(pubCfg.statusCode).toBe(200);
    expect(pubCfg.json().nfcEnabled).toBe(false);

    const bk2Res = await app.inject({
      method: "POST",
      url: "/api/bookings",
      payload: {
        tableId: table2Id,
        startTime: new Date().toISOString(),
        partySize: 2,
        customerName: "Riya",
        customerPhone: "9876543212",
      },
    });
    const bk2 = bk2Res.json().booking;
    const manCheckIn = await app.inject({
      method: "POST",
      url: `/api/bookings/${bk2.id}/check-in`,
      payload: { bookingToken: bk2.bookingToken },
    });
    expect(manCheckIn.statusCode).toBe(200);
    expect(manCheckIn.json().status).toBe("OCCUPIED");

    const manLeave = await app.inject({
      method: "POST",
      url: `/api/bookings/${bk2.id}/leave`,
      payload: { bookingToken: bk2.bookingToken },
    });
    expect(manLeave.statusCode).toBe(200);
    expect(manLeave.json().status).toBe("AVAILABLE");

    await app.close();
  });
});
