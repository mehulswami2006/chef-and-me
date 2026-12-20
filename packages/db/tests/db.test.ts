import { describe, expect, it } from "vitest";
import {
  createDbConnection,
  menuItems,
  restaurantSettings,
  runMigrations,
  seedDatabase,
  staff,
  verifyPin,
} from "../src/index.js";

describe("database migrations and seed", () => {
  it("applies migrations, seeds idempotently, and hashes staff PINs", async () => {
    const conn = await createDbConnection("pglite://memory");
    try {
      await runMigrations(conn);
      const first = await seedDatabase(conn.db);
      const second = await seedDatabase(conn.db);

      expect(Object.keys(first.menuItemIds)).toContain("Margherita Pizza");
      expect(Object.keys(first.menuItemIds)).toContain("Pizza & Fries Combo");
      expect(Object.keys(second.tableIds)).toHaveLength(4);

      const settings = await conn.db.select().from(restaurantSettings);
      expect(settings).toHaveLength(1);
      expect(settings[0]?.chefDeviceCount).toBe(1);
      expect(settings[0]?.pickupQrExpiryMins).toBe(60);
      expect(settings[0]?.nfcEnabled).toBe(true);

      const items = await conn.db.select().from(menuItems);
      expect(items).toHaveLength(4);

      const staffRows = await conn.db.select().from(staff);
      expect(staffRows.map((s) => s.role).sort()).toEqual([
        "CHEF",
        "KIOSK",
        "OWNER",
      ]);
      const chef = staffRows.find((s) => s.role === "CHEF");
      expect(chef && verifyPin("2222", chef.pinHash)).toBe(true);
      expect(chef && verifyPin("9999", chef.pinHash)).toBe(false);
    } finally {
      await conn.close();
    }
  });
});
