import { createDbConnection } from "./client.js";
import { runMigrations } from "./migrate.js";

const conn = await createDbConnection();
try {
  await runMigrations(conn);
  console.log(`Migrations applied successfully (${conn.dialect}).`);
} finally {
  await conn.close();
}
