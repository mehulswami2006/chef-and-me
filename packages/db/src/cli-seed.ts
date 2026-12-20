import { createDbConnection } from "./client.js";
import { runMigrations } from "./migrate.js";
import { seedDatabase } from "./seed.js";

const conn = await createDbConnection();
try {
  await runMigrations(conn);
  await seedDatabase(conn.db);
  console.log(`Seed applied successfully (${conn.dialect}).`);
} finally {
  await conn.close();
}
