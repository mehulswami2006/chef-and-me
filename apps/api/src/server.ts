import { createDbConnection, runMigrations, seedDatabase } from "@chef-and-me/db";
import { Server as SocketIOServer } from "socket.io";
import { buildApp } from "./app.js";
import { verifyStaffToken } from "./lib/auth.js";
import { startBackgroundSweeps } from "./services/jobs.js";

async function main() {
  const conn = await createDbConnection();
  await runMigrations(conn);
  if (process.env.AUTO_SEED === "true") {
    await seedDatabase(conn.db);
  }

  const { app, setEmitter, push } = await buildApp({ db: conn.db });

  const io = new SocketIOServer(app.server, {
    cors: {
      origin: process.env.CLIENT_ORIGIN ?? true,
      credentials: true,
    },
  });

  io.on("connection", (socket) => {
    socket.on("join:menu", () => {
      void socket.join("menu-public");
    });

    socket.on("join:order", (orderId: string) => {
      if (typeof orderId === "string" && orderId.length > 0) {
        void socket.join(`order:${orderId}`);
      }
    });

    socket.on("join:booking", (bookingId: string) => {
      if (typeof bookingId === "string" && bookingId.length > 0) {
        void socket.join(`booking:${bookingId}`);
      }
    });

    socket.on("join:kitchen", () => {
      const cookieHeader = socket.handshake.headers.cookie ?? "";
      const tokenMatch = cookieHeader.match(/cm_staff_token=([^;]+)/);
      const token =
        tokenMatch?.[1] ??
        (typeof socket.handshake.auth?.token === "string"
          ? socket.handshake.auth.token
          : undefined);
      if (!token) return;
      const staff = verifyStaffToken(token);
      if (staff && (staff.role === "CHEF" || staff.role === "OWNER")) {
        void socket.join("kitchen");
      }
    });
  });

  setEmitter(io);

  const stopSweeps = startBackgroundSweeps({
    db: conn.db,
    getEmitter: () => io,
    push,
  });

  const port = Number.parseInt(process.env.PORT ?? "3001", 10);
  await app.listen({ port, host: "0.0.0.0" });
  console.log(`Chef and Me API listening on http://0.0.0.0:${port}`);

  const shutdown = async () => {
    stopSweeps();
    await app.close();
    await conn.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
