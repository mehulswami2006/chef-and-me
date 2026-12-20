import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import type { AppDb } from "@chef-and-me/db";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerInventoryRoutes } from "./routes/inventory.js";
import { registerMenuRoutes } from "./routes/menu.js";
import type { RealtimeEmitter } from "./services/outbox.js";

export interface BuildAppOptions {
  db: AppDb;
  emitter?: RealtimeEmitter | null;
  enableRateLimit?: boolean;
}

export async function buildApp(
  opts: BuildAppOptions,
): Promise<{ app: FastifyInstance; setEmitter: (e: RealtimeEmitter) => void }> {
  let emitter: RealtimeEmitter | null = opts.emitter ?? null;
  const getEmitter = () => emitter;
  const setEmitter = (e: RealtimeEmitter) => {
    emitter = e;
  };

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

  registerAuthRoutes(app, opts.db);
  registerMenuRoutes(app, opts.db, getEmitter);
  registerInventoryRoutes(app, opts.db, getEmitter);

  return { app, setEmitter };
}
