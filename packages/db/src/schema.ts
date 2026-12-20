import {
  bigserial,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  BaseUnit,
  BookingStatus,
  CameraRoi,
  KitchenStatus,
  ManualOverride,
  OrderStatus,
  OrderType,
  StaffRole,
  StockMovementReason,
  TableStatus,
} from "@chef-and-me/shared";

export const restaurantSettings = pgTable("restaurant_settings", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull().default("Chef and Me"),
  timezone: text("timezone").notNull().default("Asia/Kolkata"),
  kitchenStatus: text("kitchen_status")
    .$type<KitchenStatus>()
    .notNull()
    .default("OPEN"),
  breakResumeAt: timestamp("break_resume_at", { withTimezone: true }),
  openTime: time("open_time").notNull().default("09:00:00"),
  closeTime: time("close_time").notNull().default("23:00:00"),
  lastOrderCutoffMins: integer("last_order_cutoff_mins").notNull().default(15),
  gstPercent: numeric("gst_percent", { precision: 5, scale: 2 })
    .notNull()
    .default("5.00"),
  upiId: text("upi_id"),
  qrImageUrl: text("qr_image_url"),
  chefDeviceCount: integer("chef_device_count").notNull().default(1),
  busyThresholdOrders: integer("busy_threshold_orders").notNull().default(12),
  bookingSlotMins: integer("booking_slot_mins").notNull().default(60),
  noShowGraceMins: integer("no_show_grace_mins").notNull().default(15),
  paymentHoldMins: integer("payment_hold_mins").notNull().default(5),
  pickupQrExpiryMins: integer("pickup_qr_expiry_mins").notNull().default(60),
  nfcEnabled: boolean("nfc_enabled").notNull().default(true),
  lateFeePaise: integer("late_fee_paise").notNull().default(5000),
  lateFeeResponseMins: integer("late_fee_response_mins").notNull().default(5),
  lateExtensionMins: integer("late_extension_mins").notNull().default(15),
  cameraDetectionEnabled: boolean("camera_detection_enabled")
    .notNull()
    .default(false),
  cameraEmptyConfirmSecs: integer("camera_empty_confirm_secs")
    .notNull()
    .default(90),
  vacancyPromptTimeoutMins: integer("vacancy_prompt_timeout_mins")
    .notNull()
    .default(10),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const ingredients = pgTable("ingredients", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
  baseUnit: text("base_unit").$type<BaseUnit>().notNull(),
  stockQty: numeric("stock_qty", { precision: 12, scale: 3 })
    .notNull()
    .default("0.000"),
  lowStockThreshold: numeric("low_stock_threshold", { precision: 12, scale: 3 })
    .notNull()
    .default("0.000"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const menuItems = pgTable("menu_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  category: text("category").notNull().default("Mains"),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  pricePaise: integer("price_paise").notNull(),
  isCombo: boolean("is_combo").notNull().default(false),
  isAvailable: boolean("is_available").notNull().default(true),
  manualOverride: text("manual_override")
    .$type<ManualOverride>()
    .notNull()
    .default("AUTO"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const recipes = pgTable(
  "recipes",
  {
    menuItemId: uuid("menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "restrict" }),
    qtyRequired: numeric("qty_required", { precision: 12, scale: 3 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.menuItemId, table.ingredientId] })],
);

export const modifiers = pgTable("modifiers", {
  id: uuid("id").defaultRandom().primaryKey(),
  menuItemId: uuid("menu_item_id")
    .notNull()
    .references(() => menuItems.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  pricePaise: integer("price_paise").notNull().default(0),
  isAvailable: boolean("is_available").notNull().default(true),
});

export const modifierRecipes = pgTable(
  "modifier_recipes",
  {
    modifierId: uuid("modifier_id")
      .notNull()
      .references(() => modifiers.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => ingredients.id, { onDelete: "restrict" }),
    qtyRequired: numeric("qty_required", { precision: 12, scale: 3 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.modifierId, table.ingredientId] })],
);

export const comboItems = pgTable(
  "combo_items",
  {
    comboMenuItemId: uuid("combo_menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    childMenuItemId: uuid("child_menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "restrict" }),
    qty: integer("qty").notNull().default(1),
  },
  (table) => [
    primaryKey({
      columns: [table.comboMenuItemId, table.childMenuItemId],
    }),
  ],
);

export const tables = pgTable("tables", {
  id: uuid("id").defaultRandom().primaryKey(),
  label: text("label").notNull().unique(),
  capacity: integer("capacity").notNull(),
  status: text("status").$type<TableStatus>().notNull().default("AVAILABLE"),
  qrToken: text("qr_token").notNull().unique(),
  nfcToken: text("nfc_token").notNull().unique(),
  cameraRoiJson: jsonb("camera_roi_json").$type<CameraRoi | null>(),
});

export const seatBookings = pgTable("seat_bookings", {
  id: uuid("id").defaultRandom().primaryKey(),
  tableId: uuid("table_id")
    .notNull()
    .references(() => tables.id, { onDelete: "restrict" }),
  bookingCode: text("booking_code").notNull().unique(),
  bookingToken: text("booking_token").notNull().unique(),
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone").notNull(),
  partySize: integer("party_size").notNull(),
  startTime: timestamp("start_time", { withTimezone: true }).notNull(),
  endTime: timestamp("end_time", { withTimezone: true }).notNull(),
  status: text("status").$type<BookingStatus>().notNull().default("CONFIRMED"),
  holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  occupiedAt: timestamp("occupied_at", { withTimezone: true }),
  vacatedAt: timestamp("vacated_at", { withTimezone: true }),
  lateNotifiedAt: timestamp("late_notified_at", { withTimezone: true }),
  lateFeePaidAt: timestamp("late_fee_paid_at", { withTimezone: true }),
  extendedUntil: timestamp("extended_until", { withTimezone: true }),
  vacancyPromptSentAt: timestamp("vacancy_prompt_sent_at", {
    withTimezone: true,
  }),
  vacancyPausedUntil: timestamp("vacancy_paused_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const dailyCounters = pgTable("daily_counters", {
  businessDate: date("business_date").primaryKey(),
  lastOrderNumber: integer("last_order_number").notNull().default(0),
});

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderNumber: integer("order_number").notNull(),
    businessDate: date("business_date").notNull(),
    tableId: uuid("table_id").references(() => tables.id, {
      onDelete: "set null",
    }),
    bookingId: uuid("booking_id").references(() => seatBookings.id, {
      onDelete: "set null",
    }),
    orderType: text("order_type").$type<OrderType>().notNull(),
    status: text("status")
      .$type<OrderStatus>()
      .notNull()
      .default("PENDING_PAYMENT"),
    subtotalPaise: integer("subtotal_paise").notNull(),
    taxPaise: integer("tax_paise").notNull(),
    totalPaise: integer("total_paise").notNull(),
    allergyTags: text("allergy_tags").array().notNull().default([]),
    notes: text("notes"),
    customerName: text("customer_name"),
    customerPhone: text("customer_phone"),
    checkoutIdempotencyKey: text("checkout_idempotency_key").notNull().unique(),
    customerToken: text("customer_token").notNull().unique(),
    pickupQrToken: text("pickup_qr_token").unique(),
    pickupQrExpiresAt: timestamp("pickup_qr_expires_at", {
      withTimezone: true,
    }),
    holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("orders_business_date_number_uidx").on(
      table.businessDate,
      table.orderNumber,
    ),
  ],
);

export interface OrderModifierSnapshot {
  id: string;
  name: string;
  pricePaise: number;
}

export const orderItems = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  menuItemId: uuid("menu_item_id")
    .notNull()
    .references(() => menuItems.id, { onDelete: "restrict" }),
  itemNameSnapshot: text("item_name_snapshot").notNull(),
  qty: integer("qty").notNull(),
  unitPricePaise: integer("unit_price_paise").notNull(),
  modifiersJson: jsonb("modifiers_json")
    .$type<OrderModifierSnapshot[]>()
    .notNull()
    .default([]),
});

export const staff = pgTable("staff", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  role: text("role").$type<StaffRole>().notNull(),
  pinHash: text("pin_hash").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const orderEvents = pgTable("order_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  staffId: uuid("staff_id").references(() => staff.id, {
    onDelete: "set null",
  }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const payments = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").references(() => orders.id, {
    onDelete: "cascade",
  }),
  bookingId: uuid("booking_id").references(() => seatBookings.id, {
    onDelete: "cascade",
  }),
  purpose: text("purpose").notNull().default("ORDER"),
  provider: text("provider").notNull(),
  providerPaymentId: text("provider_payment_id").notNull().unique(),
  amountPaise: integer("amount_paise").notNull(),
  status: text("status").notNull().default("PENDING"),
  paymentUrl: text("payment_url"),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const inventoryHolds = pgTable("inventory_holds", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  ingredientId: uuid("ingredient_id")
    .notNull()
    .references(() => ingredients.id, { onDelete: "cascade" }),
  qty: numeric("qty", { precision: 12, scale: 3 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const stockMovements = pgTable("stock_movements", {
  id: uuid("id").defaultRandom().primaryKey(),
  ingredientId: uuid("ingredient_id")
    .notNull()
    .references(() => ingredients.id, { onDelete: "cascade" }),
  delta: numeric("delta", { precision: 12, scale: 3 }).notNull(),
  reason: text("reason").$type<StockMovementReason>().notNull(),
  refId: uuid("ref_id"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const outbox = pgTable("outbox", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  eventType: text("event_type").notNull(),
  room: text("room").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").references(() => orders.id, {
    onDelete: "cascade",
  }),
  bookingId: uuid("booking_id").references(() => seatBookings.id, {
    onDelete: "cascade",
  }),
  staffId: uuid("staff_id").references(() => staff.id, {
    onDelete: "cascade",
  }),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
