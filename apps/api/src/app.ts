import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { eq, restaurantSettings, type AppDb } from "@chef-and-me/db";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBookingRoutes } from "./routes/bookings.js";
import { registerCheckoutRoutes } from "./routes/checkout.js";
import { registerInventoryRoutes } from "./routes/inventory.js";
import { registerKitchenRoutes } from "./routes/kitchen.js";
import { registerMenuRoutes } from "./routes/menu.js";
import { registerSettingsAndReportRoutes } from "./routes/settings-reports.js";
import type { RealtimeEmitter } from "./services/outbox.js";
import {
  createPaymentProvider,
  type PaymentProvider,
} from "./services/payment-provider.js";
import { createPushDispatcher, type PushDispatcher } from "./services/push.js";

export interface BuildAppOptions {
  db: AppDb;
  emitter?: RealtimeEmitter | null;
  paymentProvider?: PaymentProvider;
  push?: PushDispatcher;
  enableRateLimit?: boolean;
}

export async function buildApp(opts: BuildAppOptions): Promise<{
  app: FastifyInstance;
  setEmitter: (e: RealtimeEmitter) => void;
  paymentProvider: PaymentProvider;
  push: PushDispatcher;
}> {
  let emitter: RealtimeEmitter | null = opts.emitter ?? null;
  const getEmitter = () => emitter;
  const setEmitter = (e: RealtimeEmitter) => {
    emitter = e;
  };
  const paymentProvider = opts.paymentProvider ?? createPaymentProvider();
  const push = opts.push ?? createPushDispatcher(opts.db);

  const app = Fastify({ logger: false });

  await app.register(cookie);
  await app.register(cors, {
    origin: process.env.CLIENT_ORIGIN ?? true,
    credentials: true,
  });
  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  if (opts.enableRateLimit !== false) {
    await app.register(rateLimit, {
      global: false,
      max: 100,
      timeWindow: "1 minute",
    });
  }

  app.get("/api/health", async () => ({ status: "ok" }));

  app.get("/api/config/public", async () => {
    const [settings] = await opts.db
      .select()
      .from(restaurantSettings)
      .where(eq(restaurantSettings.id, 1));
    return {
      restaurantName: settings?.name ?? "Chef and Me",
      upiId: settings?.upiId ?? null,
      nfcEnabled: settings?.nfcEnabled ?? true,
      cameraDetectionEnabled: settings?.cameraDetectionEnabled ?? false,
      paymentProvider: paymentProvider.name,
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null,
    };
  });

  registerAuthRoutes(app, opts.db);
  registerMenuRoutes(app, opts.db, getEmitter);
  registerInventoryRoutes(app, opts.db, getEmitter);
  registerCheckoutRoutes({
    app,
    db: opts.db,
    paymentProvider,
    getEmitter,
    push,
  });
  registerBookingRoutes({
    app,
    db: opts.db,
    paymentProvider,
    getEmitter,
    push,
  });
  registerKitchenRoutes({
    app,
    db: opts.db,
    getEmitter,
    push,
  });
  registerSettingsAndReportRoutes(app, opts.db, getEmitter);

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const webDist = path.resolve(__dirname, "../../web/dist");
  if (process.env.NODE_ENV !== "test" && existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      wildcard: false,
    });
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/socket.io/")) {
        return reply.code(404).send({ error: "Not found" });
      }
      return reply.sendFile("index.html");
    });
  }

  return { app, setEmitter, paymentProvider, push };
}
