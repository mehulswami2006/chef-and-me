import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { hashPin } from "./auth-hash.js";
import type { AppDb } from "./client.js";
import {
  comboItems,
  ingredients,
  menuItems,
  modifierRecipes,
  modifiers,
  recipes,
  restaurantSettings,
  staff,
  tables,
} from "./schema.js";

function randomToken(bytes = 12): string {
  return randomBytes(bytes).toString("hex");
}

export interface SeedResult {
  ingredientIds: Record<string, string>;
  menuItemIds: Record<string, string>;
  modifierIds: Record<string, string>;
  tableIds: Record<string, string>;
}

export async function seedDatabase(db: AppDb): Promise<SeedResult> {
  const existingSettings = await db
    .select()
    .from(restaurantSettings)
    .where(eq(restaurantSettings.id, 1));

  if (existingSettings.length === 0) {
    await db.insert(restaurantSettings).values({
      id: 1,
      name: "Chef and Me Kitchen",
      timezone: "Asia/Kolkata",
      kitchenStatus: "OPEN",
      openTime: "09:00:00",
      closeTime: "23:00:00",
      lastOrderCutoffMins: 15,
      gstPercent: "5.00",
      upiId: "chef@upi",
      chefDeviceCount: 1,
      busyThresholdOrders: 12,
      bookingSlotMins: 60,
      noShowGraceMins: 15,
      paymentHoldMins: 5,
      pickupQrExpiryMins: 60,
      nfcEnabled: true,
      lateFeePaise: 5000,
      lateFeeResponseMins: 5,
      lateExtensionMins: 15,
      cameraDetectionEnabled: false,
      cameraEmptyConfirmSecs: 90,
      vacancyPromptTimeoutMins: 10,
    });
  }

  const existingStaff = await db.select().from(staff);
  if (existingStaff.length === 0) {
    await db.insert(staff).values([
      { name: "Owner", role: "OWNER", pinHash: hashPin("1111") },
      { name: "Head Chef", role: "CHEF", pinHash: hashPin("2222") },
      { name: "Counter Scanner", role: "KIOSK", pinHash: hashPin("3333") },
    ]);
  }

  const existingMenu = await db.select().from(menuItems);
  if (existingMenu.length > 0) {
    const ings = await db.select().from(ingredients);
    const mods = await db.select().from(modifiers);
    const tbls = await db.select().from(tables);
    return {
      ingredientIds: Object.fromEntries(ings.map((i) => [i.name, i.id])),
      menuItemIds: Object.fromEntries(existingMenu.map((m) => [m.name, m.id])),
      modifierIds: Object.fromEntries(mods.map((m) => [m.name, m.id])),
      tableIds: Object.fromEntries(tbls.map((t) => [t.label, t.id])),
    };
  }

  const insertedIngredients = await db
    .insert(ingredients)
    .values([
      {
        name: "Pizza Dough",
        baseUnit: "pcs",
        stockQty: "20.000",
        lowStockThreshold: "5.000",
      },
      {
        name: "Mozzarella Cheese",
        baseUnit: "g",
        stockQty: "2000.000",
        lowStockThreshold: "400.000",
      },
      {
        name: "Tomato Sauce",
        baseUnit: "ml",
        stockQty: "3000.000",
        lowStockThreshold: "500.000",
      },
      {
        name: "Fresh Basil",
        baseUnit: "g",
        stockQty: "300.000",
        lowStockThreshold: "50.000",
      },
      {
        name: "Potato Fries",
        baseUnit: "g",
        stockQty: "2500.000",
        lowStockThreshold: "400.000",
      },
      {
        name: "Espresso Shot",
        baseUnit: "pcs",
        stockQty: "40.000",
        lowStockThreshold: "10.000",
      },
      {
        name: "Milk",
        baseUnit: "ml",
        stockQty: "5000.000",
        lowStockThreshold: "1000.000",
      },
      {
        name: "Oat Milk",
        baseUnit: "ml",
        stockQty: "1000.000",
        lowStockThreshold: "200.000",
      },
    ])
    .returning();

  const ingByName = Object.fromEntries(
    insertedIngredients.map((i) => [i.name, i.id]),
  );

  const insertedMenu = await db
    .insert(menuItems)
    .values([
      {
        category: "Mains",
        name: "Margherita Pizza",
        description: "Wood-fired crust with tomato sauce, mozzarella & basil",
        pricePaise: 24900,
        isCombo: false,
      },
      {
        category: "Sides",
        name: "Crispy Fries",
        description: "Golden salted potato fries",
        pricePaise: 9900,
        isCombo: false,
      },
      {
        category: "Drinks",
        name: "Iced Latte",
        description: "Double espresso over chilled milk",
        pricePaise: 14900,
        isCombo: false,
      },
      {
        category: "Combos",
        name: "Pizza & Fries Combo",
        description: "1 Margherita Pizza + 1 Crispy Fries + 1 Iced Latte",
        pricePaise: 44900,
        isCombo: true,
      },
    ])
    .returning();

  const menuByName = Object.fromEntries(
    insertedMenu.map((m) => [m.name, m.id]),
  );

  await db.insert(recipes).values([
    {
      menuItemId: menuByName["Margherita Pizza"]!,
      ingredientId: ingByName["Pizza Dough"]!,
      qtyRequired: "1.000",
    },
    {
      menuItemId: menuByName["Margherita Pizza"]!,
      ingredientId: ingByName["Mozzarella Cheese"]!,
      qtyRequired: "120.000",
    },
    {
      menuItemId: menuByName["Margherita Pizza"]!,
      ingredientId: ingByName["Tomato Sauce"]!,
      qtyRequired: "80.000",
    },
    {
      menuItemId: menuByName["Margherita Pizza"]!,
      ingredientId: ingByName["Fresh Basil"]!,
      qtyRequired: "5.000",
    },
    {
      menuItemId: menuByName["Crispy Fries"]!,
      ingredientId: ingByName["Potato Fries"]!,
      qtyRequired: "180.000",
    },
    {
      menuItemId: menuByName["Iced Latte"]!,
      ingredientId: ingByName["Espresso Shot"]!,
      qtyRequired: "1.000",
    },
    {
      menuItemId: menuByName["Iced Latte"]!,
      ingredientId: ingByName["Milk"]!,
      qtyRequired: "200.000",
    },
  ]);

  await db.insert(comboItems).values([
    {
      comboMenuItemId: menuByName["Pizza & Fries Combo"]!,
      childMenuItemId: menuByName["Margherita Pizza"]!,
      qty: 1,
    },
    {
      comboMenuItemId: menuByName["Pizza & Fries Combo"]!,
      childMenuItemId: menuByName["Crispy Fries"]!,
      qty: 1,
    },
    {
      comboMenuItemId: menuByName["Pizza & Fries Combo"]!,
      childMenuItemId: menuByName["Iced Latte"]!,
      qty: 1,
    },
  ]);

  const insertedModifiers = await db
    .insert(modifiers)
    .values([
      {
        menuItemId: menuByName["Margherita Pizza"]!,
        name: "Extra Mozzarella",
        pricePaise: 4900,
      },
      {
        menuItemId: menuByName["Iced Latte"]!,
        name: "Switch to Oat Milk",
        pricePaise: 3500,
      },
    ])
    .returning();

  const modByName = Object.fromEntries(
    insertedModifiers.map((m) => [m.name, m.id]),
  );

  await db.insert(modifierRecipes).values([
    {
      modifierId: modByName["Extra Mozzarella"]!,
      ingredientId: ingByName["Mozzarella Cheese"]!,
      qtyRequired: "60.000",
    },
    {
      modifierId: modByName["Switch to Oat Milk"]!,
      ingredientId: ingByName["Oat Milk"]!,
      qtyRequired: "200.000",
    },
  ]);

  const insertedTables = await db
    .insert(tables)
    .values([
      {
        label: "Table 1",
        capacity: 2,
        status: "AVAILABLE",
        qrToken: `qr_t1_${randomToken(8)}`,
        nfcToken: `nfc_t1_${randomToken(8)}`,
        cameraRoiJson: { x: 40, y: 60, w: 180, h: 140 },
      },
      {
        label: "Table 2",
        capacity: 4,
        status: "AVAILABLE",
        qrToken: `qr_t2_${randomToken(8)}`,
        nfcToken: `nfc_t2_${randomToken(8)}`,
        cameraRoiJson: { x: 260, y: 60, w: 200, h: 160 },
      },
      {
        label: "Table 3",
        capacity: 4,
        status: "AVAILABLE",
        qrToken: `qr_t3_${randomToken(8)}`,
        nfcToken: `nfc_t3_${randomToken(8)}`,
        cameraRoiJson: { x: 40, y: 240, w: 200, h: 160 },
      },
      {
        label: "Table 4",
        capacity: 6,
        status: "AVAILABLE",
        qrToken: `qr_t4_${randomToken(8)}`,
        nfcToken: `nfc_t4_${randomToken(8)}`,
        cameraRoiJson: { x: 260, y: 240, w: 220, h: 180 },
      },
    ])
    .returning();

  return {
    ingredientIds: ingByName,
    menuItemIds: menuByName,
    modifierIds: modByName,
    tableIds: Object.fromEntries(insertedTables.map((t) => [t.label, t.id])),
  };
}
