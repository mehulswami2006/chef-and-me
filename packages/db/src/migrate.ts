import type { DbConnection } from "./client.js";

export const INIT_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS restaurant_settings (
  id INTEGER PRIMARY KEY DEFAULT 1,
  name TEXT NOT NULL DEFAULT 'Chef and Me',
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  kitchen_status TEXT NOT NULL DEFAULT 'OPEN',
  break_resume_at TIMESTAMPTZ,
  open_time TIME NOT NULL DEFAULT '09:00:00',
  close_time TIME NOT NULL DEFAULT '23:00:00',
  last_order_cutoff_mins INTEGER NOT NULL DEFAULT 15,
  gst_percent NUMERIC(5,2) NOT NULL DEFAULT 5.00,
  upi_id TEXT,
  qr_image_url TEXT,
  chef_device_count INTEGER NOT NULL DEFAULT 1,
  busy_threshold_orders INTEGER NOT NULL DEFAULT 12,
  booking_slot_mins INTEGER NOT NULL DEFAULT 60,
  no_show_grace_mins INTEGER NOT NULL DEFAULT 15,
  payment_hold_mins INTEGER NOT NULL DEFAULT 5,
  pickup_qr_expiry_mins INTEGER NOT NULL DEFAULT 60,
  nfc_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  late_fee_paise INTEGER NOT NULL DEFAULT 5000,
  late_fee_response_mins INTEGER NOT NULL DEFAULT 5,
  late_extension_mins INTEGER NOT NULL DEFAULT 15,
  camera_detection_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  camera_empty_confirm_secs INTEGER NOT NULL DEFAULT 90,
  vacancy_prompt_timeout_mins INTEGER NOT NULL DEFAULT 10,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ingredients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  base_unit TEXT NOT NULL,
  stock_qty NUMERIC(12,3) NOT NULL DEFAULT 0.000,
  low_stock_threshold NUMERIC(12,3) NOT NULL DEFAULT 0.000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL DEFAULT 'Mains',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_paise INTEGER NOT NULL,
  is_combo BOOLEAN NOT NULL DEFAULT FALSE,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  manual_override TEXT NOT NULL DEFAULT 'AUTO',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS recipes (
  menu_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  ingredient_id UUID NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
  qty_required NUMERIC(12,3) NOT NULL,
  PRIMARY KEY (menu_item_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS modifiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_paise INTEGER NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS modifier_recipes (
  modifier_id UUID NOT NULL REFERENCES modifiers(id) ON DELETE CASCADE,
  ingredient_id UUID NOT NULL REFERENCES ingredients(id) ON DELETE RESTRICT,
  qty_required NUMERIC(12,3) NOT NULL,
  PRIMARY KEY (modifier_id, ingredient_id)
);

CREATE TABLE IF NOT EXISTS combo_items (
  combo_menu_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  child_menu_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
  qty INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (combo_menu_item_id, child_menu_item_id)
);

CREATE TABLE IF NOT EXISTS tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL UNIQUE,
  capacity INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE',
  qr_token TEXT NOT NULL UNIQUE,
  nfc_token TEXT NOT NULL UNIQUE,
  camera_roi_json JSONB
);

CREATE TABLE IF NOT EXISTS seat_bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id UUID NOT NULL REFERENCES tables(id) ON DELETE RESTRICT,
  booking_code TEXT NOT NULL UNIQUE,
  booking_token TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  party_size INTEGER NOT NULL,
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'CONFIRMED',
  hold_expires_at TIMESTAMPTZ,
  occupied_at TIMESTAMPTZ,
  vacated_at TIMESTAMPTZ,
  late_notified_at TIMESTAMPTZ,
  late_fee_paid_at TIMESTAMPTZ,
  extended_until TIMESTAMPTZ,
  vacancy_prompt_sent_at TIMESTAMPTZ,
  vacancy_paused_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS btree_gist;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'seat_bookings_no_overlap'
  ) THEN
    ALTER TABLE seat_bookings
      ADD CONSTRAINT seat_bookings_no_overlap
      EXCLUDE USING gist (
        table_id WITH =,
        tstzrange(start_time, end_time, '[)') WITH &&
      )
      WHERE (status IN ('HELD', 'CONFIRMED', 'CHECKED_IN', 'LATE_WARNING'));
  END IF;
EXCEPTION
  WHEN undefined_file OR feature_not_supported OR undefined_object THEN
    RAISE NOTICE 'btree_gist exclusion constraint skipped; using transactional overlap guard';
END
$$;

CREATE TABLE IF NOT EXISTS daily_counters (
  business_date DATE PRIMARY KEY,
  last_order_number INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number INTEGER NOT NULL,
  business_date DATE NOT NULL,
  table_id UUID REFERENCES tables(id) ON DELETE SET NULL,
  booking_id UUID REFERENCES seat_bookings(id) ON DELETE SET NULL,
  order_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  subtotal_paise INTEGER NOT NULL,
  tax_paise INTEGER NOT NULL,
  total_paise INTEGER NOT NULL,
  allergy_tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  notes TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  checkout_idempotency_key TEXT NOT NULL UNIQUE,
  customer_token TEXT NOT NULL UNIQUE,
  pickup_qr_token TEXT UNIQUE,
  pickup_qr_expires_at TIMESTAMPTZ,
  hold_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS orders_business_date_number_uidx
  ON orders(business_date, order_number);

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
  item_name_snapshot TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price_paise INTEGER NOT NULL,
  modifiers_json JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE IF NOT EXISTS staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  staff_id UUID REFERENCES staff(id) ON DELETE SET NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES orders(id) ON DELETE CASCADE,
  booking_id UUID REFERENCES seat_bookings(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL DEFAULT 'ORDER',
  provider TEXT NOT NULL,
  provider_payment_id TEXT NOT NULL UNIQUE,
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payment_url TEXT,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ingredient_id UUID NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty NUMERIC(12,3) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS inventory_holds_expires_idx
  ON inventory_holds(expires_at);

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id UUID NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  delta NUMERIC(12,3) NOT NULL,
  reason TEXT NOT NULL,
  ref_id UUID,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS outbox (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  room TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS outbox_unpublished_idx
  ON outbox(id) WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES orders(id) ON DELETE CASCADE,
  booking_id UUID REFERENCES seat_bookings(id) ON DELETE CASCADE,
  staff_id UUID REFERENCES staff(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export async function runMigrations(conn: DbConnection): Promise<void> {
  await conn.execRaw(INIT_MIGRATION_SQL);
}
