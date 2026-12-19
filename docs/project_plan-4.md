# Direct Chef-to-Customer Restaurant App — Complete Blueprint

A **deterministic, free-tools-only** platform (zero cloud AI APIs like ChatGPT/Claude/Gemini) that removes every intermediary between the customer and the chef. Customers book seats (optional), order from a live inventory-synced menu, pay upfront via the chef's QR (or an optional gateway), and receive a **Pickup Token**—walking up to the pickup counter when the chef marks their order ready with a single click.

---

## 1. Key Architecture & Feature Decisions
1. **QR-Verified Self-Service Pickup (No Pickup Token, No Waiters):**
   - Removed both the multi-step live tracker and spoken/numbered pickup tokens.
   - When an order is finished, the customer receives a **Pickup QR Code** on their screen (*"Your order is ready! Show this QR code at the counter."*).
   - At the counter, a **dedicated always-on scanner device** (a fixed tablet/phone in Kiosk mode or a USB 2D QR scanner) scans the customer's QR code automatically—the chef does **not** hold or operate a scanner.
   - The moment the device scans the QR, the chef's screen immediately displays a **big Green Tick (✓ Payment Verified)** along with the **Order Number** and **Order Contents**, and marks the order `PICKED_UP` so the chef simply passes the food to the customer.
2. **100% Automatic Payment Verification (Zero Chef Payment Taps):**
   - The chef **never** manually verifies payments. Payment confirmation is fully automatic via **Payment Gateway Dynamic UPI QR / Webhooks** (or an automated Android UPI-SMS listener bridge for static QR).
   - The chef only clicks **3 things**:
     1. **`Start Order`** (when starting to cook an order)
     2. **`Finish Order`** (when the food is ready—triggers the customer's Pickup QR & alert)
     3. **`Take a Break / Resume`** (pauses new incoming orders while the chef steps away)
3. **NFC Table Check-In/Out (With Enable/Disable Toggle):**
   - Each table has an NFC tag (plus QR fallback). Chefs/owners can toggle `nfc_enabled` on/off in Settings.
   - **Tap on arrival:** Changes table from `RESERVED` → `OCCUPIED`.
   - **Tap on departure:** Changes table from `OCCUPIED` → `AVAILABLE`.
4. **Late Arrival Fee & Auto-Release:**
   - Example: Booking at **6:00 PM** → table shows `RESERVED` from **6:00–6:15 PM**.
   - At **6:15 PM**, if not `OCCUPIED`, customer receives a **Late Warning** and must pay a configurable **Late-Hold Fee** to extend the reservation; otherwise the table automatically becomes `AVAILABLE` for others.
5. **Local Offline ML Camera Vacancy Precaution (Zero Cloud AI APIs):**
   - An optional local Python worker (`ONNX Runtime` + lightweight `YOLOv8n` / `MobileNet-SSD` model running 100% offline on your own CPU/mini-PC—no ChatGPT/Claude/Gemini or external API calls) watches each table's calibrated region.
   - Because it detects `person` vs. `backpack`/`handbag`/`cup` locally, it accurately tells the difference between someone sitting at the table, someone stepping away with their bag left behind, and a truly empty table.
   - If an `OCCUPIED` table has `0 persons` detected for e.g. 90 seconds, the system sends the customer a precaution message: *"Have you finished your meal, or did you just step away (e.g., washroom)?"* before ever releasing the table.
6. **Complete Pre-Code Specification:**
   - Added missing tables (`outbox`, `push_subscriptions`, `modifiers`, `modifier_recipes`, `restaurant_settings`, `checkout_idempotency_key`).
   - Added full REST API + Socket.IO event contract, screen-by-screen UI map, and edge-case rules.

---

## 2. System Architecture

```mermaid
flowchart LR
    subgraph Clients ["Clients (Desktop & Mobile PWA)"]
        C["Customer App\n(Menu, Seat Booking, Chef QR Pay, Pickup Token)"]
        K["Chef App\n(Payment Verify, KDS + Spoken TTS, 1-Click Ready, Inventory)"]
    end

    subgraph Server ["Single Server (Node.js + TypeScript)"]
        CADDY["Caddy (Auto-HTTPS)"]
        API["Fastify REST API + Static PWA"]
        WS["Socket.IO (Rooms + Replay)"]
        INV["Deterministic Inventory Engine"]
        JOBS["pg-boss (Hold Expiry, No-Show, Backups)"]
    end

    subgraph Data ["Data, Hardware & Browser APIs"]
        DB[("PostgreSQL 16\nACID + btree_gist + LISTEN/NOTIFY")]
        PUSH["Web Push (VAPID, free)"]
        TTS["Web Speech API (Device TTS, zero AI)"]
        NFC["Table NFC Tags\n(URL / NDEF, toggled)"]
        CAM["Optional Local ML Camera Worker\n(ONNX Runtime + YOLOv8n, 100% Offline)"]
    end

    C <-->|HTTPS / WSS| CADDY
    K <-->|HTTPS / WSS| CADDY
    CADDY --> API
    CADDY --> WS
    API --> INV
    API <--> DB
    INV <--> DB
    JOBS <--> DB
    API --> PUSH
    K --> TTS
    NFC -->|Opens Table URL| C
    CAM -->|Table Vacant Event| API
```

---

## 3. End-to-End Flows

### A. Automatic Prepay, Kitchen Start/Finish & QR Pickup Flow

```mermaid
sequenceDiagram
    actor Customer
    participant API as Backend API
    participant DB as PostgreSQL
    participant Pay as Auto Payment (Gateway / UPI Bridge)
    participant Scanner as Counter Scanner
    actor Chef as Chef Phone / KDS

    Customer->>API: POST /checkout (cart, optional table/slot, Idempotency-Key)
    API->>DB: BEGIN (lock ingredients in sorted id order + lock seat if booked)
    alt Kitchen ON_BREAK / CLOSED or out of stock
        DB-->>API: Rollback
        API-->>Customer: 409/403 (fresh availability or break message)
    else Available
        DB-->>API: Create InventoryHold (5 min) + SeatHold + Order (PENDING_PAYMENT)
        API->>Pay: Create Dynamic UPI QR / PaymentIntent
        Pay-->>API: Payment QR / Checkout URL
        API-->>Customer: Pay Screen + Countdown
    end

    Customer->>Pay: Pays via UPI / Card / Apple Pay
    Pay->>API: Automatic Webhook / SMS-Bridge Confirmation
    API->>DB: Hold -> Permanent Stock Deduction + Status -> PAID + Outbox
    API->>DB: Recalculate affected MenuItem.is_available
    API-->>Chef: WS "order:new" (Chime + Spoken TTS: "New order, 2 Margherita...")
    API-->>Customer: WS "order:confirmed" & "menu:availability_updated"

    Chef->>API: POST /kitchen/orders/:id/start ("Start Order")
    API->>DB: Status -> PREPARING
    Chef->>API: POST /kitchen/orders/:id/finish ("Finish Order")
    API->>DB: Status -> READY + pickup_qr_token + expires_at (ready_at + 1 hr) + Outbox
    API-->>Customer: WS "order:ready" + Web Push ("Order Ready! Show QR at counter")

    Customer->>Scanner: Holds Pickup QR to counter scanner device
    Scanner->>API: POST /api/kiosk/verify-pickup-qr (auto-scan)
    API->>DB: Verify PAID + READY + now() <= pickup_qr_expires_at -> mark PICKED_UP
    API-->>Chef: WS "order:pickup_verified" (Green Tick + Order # + Contents)
    Chef->>Customer: Passes food to customer
```

---

### B. Automated Inventory & Modifiers Engine
Dishes **and** paid add-ons/modifiers (e.g., *"Extra Cheese"*, *"Oat Milk"*) are linked to `ingredients` in base units (`g`, `ml`, `pcs` as `NUMERIC(12,3)`).

- **Dish Availability Rule:**
  $$\text{Dish Available} = (\text{manual\_override} \neq \text{FORCE\_OFF}) \land \forall r \in \text{Recipe}(\text{dish}): (\text{stock\_qty} - \text{active\_holds}) \ge r.\text{qty\_required}$$
- **Modifier Availability Rule:**
  Each modifier option (e.g., *Extra Cheese*) has its own `modifier_recipes` rows. If cheese runs low, *"Extra Cheese"* automatically disables even if the base pizza is still available (or vice versa).
- **Combo / Meal Bundle Availability Rule:**
  Combos (e.g., *Burger + Fries + Drink*) link to child dishes via `combo_items(combo_menu_item_id, child_menu_item_id, qty)`. A combo is `is_available = true` only if its own `manual_override != FORCE_OFF` **and** every child item's combined ingredient requirements are satisfied by `(stock_qty - active_holds)`. Ordering a combo atomically deducts all child items' ingredients.
- **"No Onion" / Removal Notes:** Stored as text instructions for the chef; does not add stock back unless explicitly configured, keeping accounting predictable.
- **Triggers that Recalculate Availability:**
  1. Checkout hold created.
  2. Hold expired (reaped by `pg-boss` every 30s) or payment rejected by chef.
  3. Payment confirmed (hold converted to permanent `stock_movements` deduction).
  4. Chef logs restock, waste/spoilage, daily physical stock-take, or edits a recipe.
  5. Chef toggles emergency **"86 / Pause Dish"**.

---

### C. Table Lifecycle, NFC Check-In/Out, Late Fee & Camera Vacancy Precaution
Every table has three live states: **`AVAILABLE`**, **`RESERVED`**, and **`OCCUPIED`**.

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE
    AVAILABLE --> RESERVED: Seat booked (e.g. 6:00 PM)
    RESERVED --> OCCUPIED: NFC tap (or QR/manual check-in) during 6:00–6:15
    RESERVED --> LATE_WARNING: 6:15 PM reached & not OCCUPIED
    LATE_WARNING --> RESERVED: Customer pays Late-Hold Fee (extends slot)
    LATE_WARNING --> AVAILABLE: Fee unpaid after 5 min (auto-released)
    OCCUPIED --> VACANCY_CHECK: Camera detects empty table for 90s
    VACANCY_CHECK --> OCCUPIED: Customer taps "Stepped away (Washroom)"
    VACANCY_CHECK --> AVAILABLE: Customer taps "Finished" or 10-min no-reply
    OCCUPIED --> AVAILABLE: Customer taps NFC tag on leaving
```

1. **NFC Tag Flow (Toggled via `nfc_enabled` in Settings):**
   - Each table has a programmable NFC sticker encoding `https://<domain>/t/<table_id>?nfc=<nfc_token>`. Both iOS and Android open URL NFC tags natively when tapped—no app install required. (Android Chrome can also use Web NFC `NDEFReader`).
   - **On Arrival:** Tapping the tag verifies the customer's active booking (or starts a walk-in session if `AVAILABLE`) and flips the table from **`RESERVED` → `OCCUPIED`**.
   - **On Departure:** Tapping the same tag while `OCCUPIED` flips the table back to **`AVAILABLE`**.
   - **Toggle Off:** When `nfc_enabled = false`, the NFC tap route is disabled and tables fall back to QR code / in-app check-in & leave buttons.
2. **Late Arrival & Fee Rule:**
   - Example: Customer books **6:00 PM**. From **6:00–6:15 PM** (`no_show_grace_mins = 15`), the table shows **`RESERVED`**.
   - At **6:15 PM**, a `pg-boss` job triggers if the table is still not `OCCUPIED`:
     - Sends a **Late Warning** (Web Push + in-app) with a **"Pay ₹50 Late-Hold Fee to Keep Table"** button.
     - Paying the fee (via the same Chef QR / Gateway flow) extends the reservation by `late_extension_mins` (e.g., 15 mins).
     - If unpaid after `late_fee_response_mins` (e.g., 5 mins), the booking becomes `NO_SHOW` and the table immediately becomes **`AVAILABLE`**.
3. **Local Offline ML Camera Vacancy Precaution (Toggled via `camera_detection_enabled`):**
   - A lightweight local Python worker (`ONNX Runtime` + `YOLOv8n` ONNX model, running 100% offline—no external AI APIs, no cloud video upload, no recording) reads the local RTSP/USB camera stream and inspects each table's calibrated **Region of Interest (ROI)**.
   - It detects `person` presence (and optionally personal items like `backpack` / `handbag` / `cup`).
   - If an `OCCUPIED` table has `0 persons` continuously for `camera_empty_confirm_secs` (e.g., 90 seconds), it does **not** immediately free the table. Instead, it sends the customer a precaution prompt:
     > *"Your table appears empty. Have you finished your meal, or did you just step away (e.g., washroom)?"*
     - **`Just stepped away`** → keeps table `OCCUPIED` and pauses camera checks for 10 minutes.
     - **`Finished & left`** → marks table `AVAILABLE` immediately.
     - **No response after 10 minutes** (while still `0 persons`) → auto-releases table to `AVAILABLE` and notifies the chef.

---

## 4. Complete Database Schema (PostgreSQL 16)

All tables use `uuid` primary keys (except `order_events` / `outbox` which use `bigserial` for strict ordering).

```mermaid
erDiagram
    RESTAURANT_SETTINGS {
        int id PK
        text name
        text timezone
        time open_time
        time close_time
        int last_order_cutoff_mins
        numeric gst_percent
        text upi_id
        text qr_image_url
        int booking_slot_mins
        int no_show_grace_mins
        int payment_hold_mins
    }
    INGREDIENTS ||--o{ RECIPES : "used in"
    INGREDIENTS ||--o{ MODIFIER_RECIPES : "used in"
    INGREDIENTS ||--o{ STOCK_MOVEMENTS : "audit"
    INGREDIENTS ||--o{ INVENTORY_HOLDS : "locked by"
    MENU_ITEMS ||--o{ RECIPES : "requires"
    MENU_ITEMS ||--o{ MODIFIERS : "has options"
    MENU_ITEMS ||--o{ ORDER_ITEMS : "ordered as"
    MODIFIERS ||--o{ MODIFIER_RECIPES : "requires"
    TABLES ||--o{ SEAT_BOOKINGS : "reserved"
    TABLES ||--o{ ORDERS : "optional seat"
    ORDERS ||--|{ ORDER_ITEMS : "contains"
    ORDERS ||--o{ ORDER_EVENTS : "audit"
    ORDERS ||--o{ PAYMENTS : "paid via"
    ORDERS ||--o{ INVENTORY_HOLDS : "holds"
    ORDERS ||--o{ PUSH_SUBSCRIPTIONS : "notifies"
    STAFF ||--o{ ORDER_EVENTS : "acted by"
```

### Key Table Additions & Constraints
| Table | Purpose & Key Columns |
| :--- | :--- |
| **`restaurant_settings`** | Single-row config: hours, `kitchen_status` (`OPEN | ON_BREAK | CLOSED`), `break_resume_at`, `chef_device_count` (`1 | 2`), `busy_threshold_orders` (`12`), `last_order_cutoff_mins`, `gst_percent`, `booking_slot_mins` (`60`), `no_show_grace_mins` (`15`), `payment_hold_mins` (`5`), `pickup_qr_expiry_mins` (`60`), `nfc_enabled` (`bool`), `late_fee_paise`, `late_fee_response_mins` (`5`), `late_extension_mins` (`15`), `camera_detection_enabled` (`bool`), `camera_empty_confirm_secs` (`90`), `vacancy_prompt_timeout_mins` (`10`). |
| **`tables`** | `id, label, capacity, status (AVAILABLE | RESERVED | OCCUPIED), qr_token, nfc_token, camera_roi_json (x, y, w, h + empty baseline)`. |
| **`modifiers` & `modifier_recipes`** | `modifiers(id, menu_item_id, name, price_paise, is_available)` + `modifier_recipes(modifier_id, ingredient_id, qty_required)`. |
| **`combo_items`** | `combo_menu_item_id FK, child_menu_item_id FK, qty` — links bundle/combo dishes to their component menu items for unified inventory sync. |
| **`orders`** | Includes `pickup_qr_token` (signed/unguessable QR payload), `pickup_qr_expires_at` (`ready_at + 1 hour`), `allergy_tags text[]`, `checkout_idempotency_key UNIQUE`, `customer_token` (unguessable secret for URL access), `order_type` (`PICKUP_ONLY | DINE_IN_PICKUP`), `status`: `PENDING_PAYMENT → PAID → PREPARING → READY → PICKED_UP` (plus `EXPIRED | CANCELLED | REFUND_REQUIRED`). |
| **`payments`** | `id, order_id, provider (GATEWAY_UPI | UPI_BRIDGE), provider_payment_id UNIQUE, amount_paise, status, confirmed_at`. |
| **`seat_bookings`** | `btree_gist` exclusion constraint on `(table_id, tstzrange(start_time, end_time)) WHERE status IN ('HELD', 'CONFIRMED', 'CHECKED_IN')`, plus `occupied_at`, `vacated_at`, `late_notified_at`, `late_fee_paid_at`, `extended_until`, `vacancy_prompt_sent_at`, `vacancy_paused_until`. |
| **`outbox`** | `id bigserial PK, event_type, room, payload jsonb, created_at, published_at`. Written inside the same DB transaction as state changes; flushed immediately after commit. |
| **`push_subscriptions`** | `id, order_id nullable, staff_id nullable, endpoint, p256dh, auth, created_at`. |

---

## 5. Complete REST API & WebSocket Contract

### Customer Endpoints (No Login Required; Order Access via `customer_token`)
| Method & Path | Purpose |
| :--- | :--- |
| `GET /api/menu` | Returns categories, `menu_items`, `modifiers`, `is_available`, `kitchen_status`, and rush-hour busy warning (`activeOrderCount >= busy_threshold_orders`). |
| `GET /api/tables/availability?date=&time=&partySize=` | Returns free tables for the requested slot. |
| `POST /api/bookings` | Books a seat (standalone advance booking, no food yet). Returns `booking_code`. |
| `POST /api/checkout` | Requires `Idempotency-Key` header. Blocks if `kitchen_status != OPEN`. Validates stock + optional seat, creates 5-min holds, returns payment QR/checkout session + `order_id` + `customer_token`. |
| `POST /api/webhooks/payment` | Automated payment confirmation (gateway webhook or UPI SMS-bridge). Idempotently deducts stock, sets `PAID`, and sends order to chef. |
| `GET /api/orders/:id?token=` | Returns current order status (`PENDING_PAYMENT`, `PAID`, `PREPARING`, `READY`, `PICKED_UP`) and `pickup_qr_token` once `READY`. |
| `POST /api/orders/:id/push-subscribe` | Saves browser Web Push subscription for "Ready for Pickup", Late Warning, and Vacancy prompts. |
| `POST /api/tables/:id/nfc-tap` | Handles NFC tag tap (`nfc_token`): flips `RESERVED → OCCUPIED` on arrival, or `OCCUPIED → AVAILABLE` on departure (only when `nfc_enabled = true`). |
| `POST /api/bookings/:id/pay-late-fee` | Initiates Late-Hold Fee payment (Chef QR / Gateway) to extend reservation after grace period. |
| `POST /api/bookings/:id/vacancy-response` | Customer replies `STEPPED_AWAY` (keeps `OCCUPIED`, pauses camera 10m) or `FINISHED` (sets `AVAILABLE`). |

### Chef / Owner Endpoints (JWT Cookie + Role Guard: `CHEF` or `OWNER`)
| Method & Path | Purpose |
| :--- | :--- |
| `POST /api/auth/login` / `logout` | PIN / password login (`argon2`). |
| `GET /api/kitchen/orders?since=` | Active `PAID`, `PREPARING`, and `READY` orders + missed event replay. |
| `POST /api/kitchen/orders/:id/start` | Chef clicks **Start Order** → `PAID → PREPARING`. |
| `POST /api/kitchen/orders/:id/finish` | Chef clicks **Finish Order** → `PREPARING → READY`, unlocks customer's Pickup QR (`expires_at = now + 60m`), schedules a **45-min expiry reminder** job, fires WebSocket + Web Push. |
| `GET /api/reports/daily?date=&format=csv` | 1-click End-of-Day summary: total revenue, GST breakdown, unclaimed/expired orders, and tomorrow's restock list. |
| `POST /api/kiosk/verify-pickup-qr` | Secured by a locked-down **`KIOSK`** role token (cannot access `/chef/*` routes). Called automatically by the dedicated counter scanner device (or USB QR scanner) when the customer holds up their Pickup QR; verifies `PAID`, `READY`, and `now() <= pickup_qr_expires_at` (1 hour from `ready_at`), marks `PICKED_UP`, and flashes the Green Tick + Order # + Contents on the chef's screen. |
| `POST /api/kitchen/break` | Toggles `kitchen_status` between `OPEN` and `ON_BREAK` (with optional resume time) when chef takes a break. |
| `PATCH /api/kitchen/menu/:id/override` | Emergency 86 (`FORCE_OFF` / `AUTO`). |
| `GET / POST / PATCH /api/inventory/*` | Ingredients CRUD, restock, waste log, daily physical stock-take, recipes & modifier recipes. |
| `GET / POST / PATCH /api/tables/*` | Table layout, rotatable QR/NFC tokens, camera ROI calibration, check-in/release no-shows. |
| `POST /api/internal/camera/table-vacant` | Internal endpoint (shared secret) called by the local offline ML camera worker when `0 persons` are detected in an `OCCUPIED` table ROI for 90s. |
| `GET / PATCH /api/settings` | Upload Chef QR image, toggle `nfc_enabled` / `camera_detection_enabled`, set late fee, hours, GST %, slot duration. |

### Socket.IO Events (Real-Time)
| Room | Event | Payload / Trigger |
| :--- | :--- | :--- |
| `menu-public` | `kitchen:status_changed` | `{ kitchenStatus, breakResumeAt }` → shows/hides *"Chef is on a short break"* banner. |
| `kitchen` | `order:new` | Full order + items + modifiers + notes → **Chime + Spoken TTS Queue** (only after automatic payment succeeds). |
| `kitchen` | `inventory:low_stock` | `{ ingredientId, name, stockQty, threshold }` → KDS banner. |
| `kitchen` | `order:pickup_verified` | `{ orderNumber, items[], modifiers[], verifiedAt }` → shows **Green Tick (✓ Payment Verified) + Order # + Contents** on chef screen. |
| `order:{id}` | `order:status_changed` | `{ status, pickupQrToken?, readyAt? }` → shows Pickup QR + vibrates/chimes when `READY`. |
| `menu-public` / `kitchen` | `table:status_changed` | `{ tableId, status }` (`AVAILABLE | RESERVED | OCCUPIED`) → updates floor map live. |
| `booking:{id}` | `booking:late_warning` | `{ bookingId, lateFeePaise, payBy }` → prompts customer to pay Late-Hold Fee. |
| `booking:{id}` | `booking:vacancy_check` | `{ bookingId, respondBy }` → asks *"Finished meal or stepped away?"* |

---

## 6. Screen-by-Screen UI Blueprint (Desktop & Mobile)

### Customer Screens
1. **Menu & Cart (`/`):**
   - Top banner shows Open/Closed state (or "Last orders close in 15m") and optional `Table #` if scanned via QR.
   - Dishes with `is_available = false` are clearly marked **Sold Out** and disabled in real time.
   - Tapping a dish opens modifiers (add-ons) + allergy/kitchen note.
   - Cart bar at bottom → **Proceed to Pickup / Book Seat**.
2. **Seat Selection (`/book` or step in checkout):**
   - Toggle: **Pickup & Go (Takeaway)** vs **Pickup & Eat Here (Book a Seat)**.
   - If eating here: pick time (Now or later slot) + party size → shows available tables.
3. **Automatic Payment (`/pay/:orderId`):**
   - Shows **5:00 countdown timer**, **Exact Amount `₹340.00`**, and the payment gateway UPI QR / Card / Apple Pay / Google Pay checkout.
   - As soon as payment succeeds, the page automatically advances (zero manual confirmation needed).
4. **Pickup QR Screen (`/order/:orderId?token=...`):**
   - While `PAID` / `PREPARING`: shows *"Order Confirmed — Chef is preparing your food"* (+ "Enable Ready Alert" button for Web Push).
   - When `READY`: displays a **large, high-contrast Pickup QR Code** with **"Your order is ready! Show this QR code to the staff at the pickup counter."** and an expiry countdown/timestamp (**valid for 1 hour** from when marked ready; sends a Web Push reminder at **45 minutes** if still unclaimed). If 1 hour passes, it shows **"Pickup QR Expired — please check with staff."**
   - After the chef scans it: updates to **"Picked Up — Enjoy your meal!"**.
5. **Table NFC Tap & Booking Prompts (`/t/:tableId?nfc=...`):**
   - **On Arrival:** Tapping the table's NFC sticker shows *"Welcome to Table 4 — Marked as Occupied"* (and links to the menu).
   - **On Departure:** Tapping the sticker again shows *"Thanks for visiting! Table 4 is now Available"*.
   - **Late Warning Modal/Push:** *"You're past your 6:15 PM check-in window. Pay ₹50 Late-Hold Fee within 5 minutes to keep Table 4 reserved."*
   - **Vacancy Precaution Modal/Push:** *"Table 4 appears empty. Did you finish your meal or just step away (washroom)?"* with **`Just Stepped Away`** and **`I've Finished`** buttons.

### Chef Screens (High-Contrast, Large Touch Targets)
1. **Kitchen Shift Gate (`/chef/kds`):**
   - Big **`START KITCHEN SHIFT`** button (unlocks browser audio, Web Speech TTS, and Screen Wake Lock).
   - **Voice Speed & Accent Selector:** Lets the chef choose from installed `speechSynthesis` voices/accents, adjust speaking rate (`0.8x`–`1.4x`), and tap **`Test Voice`** to verify clarity over kitchen noise.
2. **KDS Main View (`/chef/kds`):**
   - **Top Bar — Break Toggle:** Quick button **`Take a Break / Resume`** (pauses new incoming orders).
   - **Pickup Verification Overlay (Auto-triggered by Counter Scanner):** When the customer scans their QR at the counter scanner device, the chef's screen pops up a clear **Green Tick (✓ Payment Verified)** with the **Order #** and **exact food items** to pass over, then **auto-clears after 15 seconds** (or on tap) so it doesn't block incoming orders.
   - **Main Grid — Paid Orders (`PAID` / `PREPARING`):** Spoken aloud sequentially via `speechSynthesis` on arrival (**structured Allergy Badges** are shown in bright red and spoken *first*). Each card has items, modifiers, allergy badges, elapsed timer, and two clear actions (also controllable hands-free via **`Space` / `Enter` keyboard shortcuts** for a Bluetooth clicker or USB foot pedal):
     - **`Start Order`** (when starting to cook)
     - **`Finish Order`** (when done—notifies customer with their Pickup QR)
   - **Single-Device Mode (`chef_device_count = 1`):** Displays a large, thumb-friendly bottom/top navigation bar to switch with 1 tap between **`Pending Orders`** (`PAID`, with badge count), **`Current Orders`** (`PREPARING`, with `Finish Order`), and **`Scan Pickup QR`** (built-in camera scanner showing the Green Tick + Order # + Contents immediately). Spoken TTS alerts keep running across all 3 tabs.
   - **Multi-Device Mode (`chef_device_count >= 2`):** Runs the KDS (`Pending` + `Current`) on Device 1 and the dedicated always-on Counter Scanner (`/kiosk/scanner`) on Device 2.
   - **Red Offline Banner:** Appears if Socket.IO heartbeat drops for >10s; auto-replays missed orders on reconnect.
3. **Counter Scanner Kiosk (`/kiosk/scanner` — Multi-Device Mode):**
   - Dedicated always-on screen/device at the pickup counter (works with a front-facing tablet camera or a plug-and-play USB 2D QR scanner), locked down to a restricted **`KIOSK`** role token so it cannot access chef orders, inventory, or settings. Customer holds up their QR → auto-scans in <1s and plays a crisp confirmation **"ding"** without the chef touching anything.
4. **Inventory, Recipes & Daily Report (`/chef/inventory`, `/chef/reports`):**
   - Ingredient list with color-coded stock bars, **+ Restock**, **- Log Waste**, **Daily Stock-Take**, **Recipe / Add-on Editor**, and **1-Click End-of-Day Report** (revenue, GST, unclaimed orders, tomorrow's restock CSV).
5. **Tables & Settings (`/chef/settings`):**
   - Upload Chef UPI QR image, set UPI ID, GST %, opening/closing hours, last-order cutoff, and manage tables/bookings.
   - **Device, NFC & Camera Toggles:** Select **Number of Chef Devices (`1 Device` vs `2+ Devices`)**, one-click toggles for **NFC Table Check-In/Out** and **Camera Vacancy Detection**, configure the **Late-Hold Fee (₹)** & grace window, and draw/calibrate each table's camera ROI box.

---

## 7. Edge-Case & Business Rules Matrix

| Scenario | Deterministic System Behavior |
| :--- | :--- |
| **Last portion sold while customer is browsing** | `POST /checkout` returns `409 Conflict` with fresh availability; customer's cart highlights the sold-out item so they can remove it. |
| **Ingredient in a combo/bundle sells out** | Any combo containing that child dish automatically flips to `is_available = false` in real time across all customer menus. |
| **Customer pays, then closes browser** | Order URL contains `customer_token` (saved in `localStorage` automatically so reopening the app restores their Pickup QR). Web Push still fires if subscribed (including the 45-min expiry reminder). |
| **Payment arrives *after* 5-min hold expired** | Backend re-checks stock in a transaction. If stock is still there, deducts & sends to kitchen. If stock was taken by someone else, marks `REFUND_REQUIRED` and triggers an automatic gateway refund. |
| **Restaurant is closed or past cutoff** | `POST /checkout` is blocked server-side (`403 Restaurant Closed`); menu stays viewable in read-only mode. |
| **Customer cancels an advance seat booking** | Free cancellation up to configurable window (e.g. 2h before); frees table immediately. |
| **Multiple orders arrive simultaneously** | FIFO speech queue announces them one by one without overlapping; unacknowledged orders re-chime every 60s. |
| **NFC disabled or customer has no NFC phone** | When `nfc_enabled = false` (or on desktop/older phones), customers use the table's QR code or an in-app *"I'm Seated"* / *"I'm Leaving"* button. |
| **Customer leaves bag at table & goes to washroom** | Camera sees the bag (non-empty ROI) and stays `OCCUPIED`. If nothing is on the table, the precaution prompt lets them tap **`Just Stepped Away`** to pause camera checks for 10 mins. |
| **Customer refuses/ignores Late-Hold Fee** | After `late_fee_response_mins` (5m), booking becomes `NO_SHOW` and the table flips to `AVAILABLE` immediately. |
| **Pickup QR scanned >1 hour after `READY`** | `POST /api/kiosk/verify-pickup-qr` rejects it (`410 Gone — QR Expired`); counter scanner shows a red **QR Expired** message instead of the green tick, and the chef can check recent paid orders if needed. |

---

## 8. Implementation Roadmap

1. **Phase 1 — Foundation & Database:** Monorepo (`pnpm`), `docker-compose.yml` (Postgres 16 + Caddy), full Drizzle schema + `btree_gist` migration, seed script.
2. **Phase 2 — Inventory & Menu Engine:** Transactional `inventory-engine.ts` (dishes + modifiers + holds + `stock_movements`), `outbox` publisher, concurrency tests (100 parallel checkouts for 5 portions = 5 wins).
3. **Phase 3 — Checkout, Chef QR Payment & Seat Booking:** `POST /checkout`, Chef QR settings/upload, `claim-paid` + `confirm-payment` / `reject-payment`, `pg-boss` hold & no-show reaper, seat booking API.
4. **Phase 4 — Chef KDS & Spoken Alerts:** Shift unlock, Payment Verification Strip, KDS grid, FIFO `speechSynthesis` queue, 1-click `ORDER READY`, reconnect replay, 86 override, inventory & stock-take UI.
5. **Phase 5 — Customer Pickup, NFC & Push:** Menu + Seat Booking + Chef QR Pay + Pickup Token screen, NFC tap route (`/t/:tableId`) + settings toggle, Late-Hold Fee flow, Web Push (VAPID), iOS install prompt, QR table generator.
6. **Phase 6 — Local ML Camera Worker, Hardening & Launch:** Optional offline `ONNX Runtime` + `YOLOv8n` camera vacancy worker + ROI calibration UI + precaution prompt, staff PIN auth, rate limiting, `pg_dump` backups to R2, Uptime Kuma monitoring, dry-run test with real kitchen phone.
