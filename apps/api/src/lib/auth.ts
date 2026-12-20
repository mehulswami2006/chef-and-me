import { createHmac, timingSafeEqual } from "node:crypto";
import type { StaffRole } from "@chef-and-me/shared";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface StaffJwtPayload {
  staffId: string;
  name: string;
  role: StaffRole;
  exp: number;
}

const COOKIE_NAME = "cm_staff_token";

function getSecret(): string {
  return process.env.JWT_SECRET ?? "dev-jwt-secret-change-in-production-32chars";
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function base64UrlDecode(input: string): string {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8");
}

export function signStaffToken(
  payload: Omit<StaffJwtPayload, "exp">,
  ttlSeconds = 60 * 60 * 16,
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const fullPayload: StaffJwtPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const sig = base64UrlEncode(
    createHmac("sha256", getSecret()).update(`${header}.${body}`).digest(),
  );
  return `${header}.${body}.${sig}`;
}

export function verifyStaffToken(token: string): StaffJwtPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  if (!header || !body || !sig) return null;

  const expectedSig = base64UrlEncode(
    createHmac("sha256", getSecret()).update(`${header}.${body}`).digest(),
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as StaffJwtPayload;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function extractStaffFromRequest(
  req: FastifyRequest,
): StaffJwtPayload | null {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  if (cookieToken) {
    return verifyStaffToken(cookieToken);
  }
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    return verifyStaffToken(authHeader.slice(7));
  }
  return null;
}

export function requireRole(allowed: readonly StaffRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const staff = extractStaffFromRequest(req);
    if (!staff) {
      return reply.code(401).send({ error: "Authentication required" });
    }
    if (!allowed.includes(staff.role)) {
      return reply.code(403).send({ error: "Forbidden for role " + staff.role });
    }
    (req as FastifyRequest & { staffUser: StaffJwtPayload }).staffUser = staff;
  };
}

export { COOKIE_NAME };
