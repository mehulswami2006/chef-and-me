import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { Pool } from "pg";
import * as schema from "./schema.js";

export type AppDb =
  | NodePgDatabase<typeof schema>
  | PgliteDatabase<typeof schema>;

export interface DbConnection {
  db: AppDb;
  execRaw: (sql: string) => Promise<void>;
  close: () => Promise<void>;
  dialect: "pg" | "pglite";
}

export async function createDbConnection(
  connectionString?: string,
): Promise<DbConnection> {
  const url = connectionString ?? process.env.DATABASE_URL;

  if (!url || url.startsWith("pglite://")) {
    const dataDir =
      url && url.startsWith("pglite://") && url !== "pglite://memory"
        ? url.replace("pglite://", "")
        : undefined;
    const client = new PGlite(dataDir);
    await client.waitReady;
    const db = drizzlePglite(client, { schema });
    return {
      db,
      dialect: "pglite",
      execRaw: async (sql: string) => {
        await client.exec(sql);
      },
      close: async () => {
        await client.close();
      },
    };
  }

  const pool = new Pool({ connectionString: url });
  const db = drizzlePg(pool, { schema });
  return {
    db,
    dialect: "pg",
    execRaw: async (sql: string) => {
      await pool.query(sql);
    },
    close: async () => {
      await pool.end();
    },
  };
}
