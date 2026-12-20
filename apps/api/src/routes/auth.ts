import { eq, staff, verifyPin, type AppDb } from "@chef-and-me/db";
import { LoginSchema } from "@chef-and-me/shared";
import type { FastifyInstance } from "fastify";
import {
  COOKIE_NAME,
  extractStaffFromRequest,
  signStaffToken,
} from "../lib/auth.js";

export function registerAuthRoutes(app: FastifyInstance, db: AppDb): void {
  app.post("/api/auth/login", async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.flatten() });
    }

    const candidates = parsed.data.role
      ? await db
          .select()
          .from(staff)
          .where(eq(staff.role, parsed.data.role))
      : await db.select().from(staff).where(eq(staff.active, true));

    const match = candidates.find(
      (s) => s.active && verifyPin(parsed.data.pin, s.pinHash),
    );
    if (!match) {
      return reply.code(401).send({ error: "Invalid PIN" });
    }

    const token = signStaffToken({
      staffId: match.id,
      name: match.name,
      role: match.role,
    });

    reply.setCookie(COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 16,
    });

    return {
      staff: { id: match.id, name: match.name, role: match.role },
      token,
    };
  });

  app.post("/api/auth/logout", async (_req, reply) => {
    reply.clearCookie(COOKIE_NAME, { path: "/" });
    return { ok: true };
  });

  app.get("/api/auth/me", async (req, reply) => {
    const user = extractStaffFromRequest(req);
    if (!user) {
      return reply.code(401).send({ error: "Not authenticated" });
    }
    return { staff: user };
  });
}
