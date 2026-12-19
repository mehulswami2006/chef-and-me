# Direct Chef-to-Customer Restaurant App — Architecture & Project Plan

A **100% deterministic, zero-AI** platform that removes all intermediaries (waiters, cashiers, manual POS) between the customer and the chef. Customers book seats, pay upfront, and receive live "order ready" alerts; the kitchen receives spoken order announcements on mobile/desktop and updates dish availability automatically from real-time ingredient inventory.

---

## 1. System Architecture

To run seamlessly on **both computers and mobile phones** with a single codebase, the frontend is built as a **Responsive Progressive Web App (PWA)** backed by a transactional PostgreSQL database and real-time WebSockets.

```mermaid
flowchart LR
    subgraph Clients ["Clients (Desktop & Mobile PWA)"]
        C["Customer App\n(Menu, Seat Booking, Prepay, Live Tracker)"]
        K["Chef KDS App\n(Order Queue, 1-Click Ready, Spoken TTS Alerts)"]
    end

    subgraph Backend ["Backend Services (Node.js + TypeScript)"]
        API["REST API (Fastify)\nAuth, Menu, Checkout, Bookings"]
        WS["WebSocket Server\nReal-time Orders & Menu Sync"]
        INV["Deterministic Inventory Engine\nRecipe Deduction & Availability"]
        CRON["Scheduled Jobs\nHold Expiry & No-Show Release"]
    end

    subgraph Infra ["Data & External Services"]
        DB[("PostgreSQL\nACID Transactions & Locking")]
        PAY["Payment Gateway\n(Stripe Webhooks)"]
        PUSH["Web Push (VAPID)\nBackground Alerts"]
    end

    C <-->|HTTPS / JSON| API
    K <-->|HTTPS / JSON| API
    C <-->|WSS| WS
    K <-->|WSS| WS
    API --> INV
    API <--> DB
    INV <--> DB
    CRON --> DB
    API <-->|PaymentIntents| PAY
    PAY -->|Webhook: payment_succeeded| API
    API -->|Ready Alerts| PUSH
```

### Recommended Tech Stack
| Layer | Technology | Why |
| :--- | :--- | :--- |
| **Frontend (Web + Mobile)** | **Next.js (React + TypeScript)** + **Tailwind CSS** + **PWA** | Single codebase for desktop browsers, mobile browsers, and installable home-screen apps on iOS/Android. |
| **Backend API & Real-Time** | **Fastify (Node.js + TypeScript)** + **Socket.IO** (or `ws`) | Low-latency WebSockets for instant kitchen alerts and live menu availability updates. |
| **Database** | **PostgreSQL** + **Drizzle ORM** (or Prisma) | Strict ACID transactions (`SELECT ... FOR UPDATE`) to prevent double-booking seats or overselling the last dish. |
| **Payments** | **Stripe** (PaymentIntents + Apple Pay / Google Pay + Webhooks) | Guarantees payment is verified cryptographically before an order ever reaches the chef. |
| **Spoken Alerts (No AI)** | **Web Speech API** (`window.speechSynthesis`) + Web Audio chime | Built into modern mobile/desktop browsers; converts order text to speech locally with zero AI/LLM calls. |
| **Notifications** | **WebSockets** (foreground) + **Web Push API** (background) | Instant "Order Ready" alerts to customers without needing native app store installs. |

---

## 2. Core Automated Workflows (Zero AI)

### A. Pay-First & Atomic Inventory Hold Flow
Customers cannot send an order to the kitchen without paying first. To prevent two customers from paying for the last portion of a dish simultaneously, checkout uses a short-lived **inventory hold**.

```mermaid
sequenceDiagram
    actor Customer
    participant API as Backend API
    participant DB as PostgreSQL
    participant Stripe
    actor Chef as Chef Phone / KDS

    Customer->>API: POST /checkout (cart items + seat/takeaway)
    API->>DB: BEGIN TRANSACTION (lock ingredient & table rows)
    alt Insufficient stock or seat taken
        DB-->>API: Rollback
        API-->>Customer: 409 Conflict (updated availability)
    else Stock & seat available
        DB-->>API: Create 5-min InventoryHold + SeatHold
        API->>Stripe: Create PaymentIntent
        Stripe-->>API: client_secret
        API-->>Customer: Return client_secret
    end

    Customer->>Stripe: Complete Payment (Card / Apple Pay / Google Pay)
    Stripe->>API: Webhook: payment_intent.succeeded
    API->>DB: Convert Hold -> Confirmed Order + Deduct Ingredients
    API->>DB: Recalculate affected MenuItem.is_available
    API-->>Chef: WS "order:new" (Chime + Spoken TTS)
    API-->>Customer: WS "menu:updated" (to all browsers) & Order Confirmed
```

> [!IMPORTANT]
> **Edge Case — Late Payment After Hold Expiry:** If a customer pays after the 5-minute hold expires and another customer already bought the remaining stock, the webhook handler detects insufficient stock and **automatically triggers a full Stripe refund** while notifying the customer.

---

### B. Automated Inventory & Dish Availability Engine
Every dish on the menu is linked to exact ingredient quantities via a `recipes` table. There is no manual "in stock / out of stock" toggling required during normal service.

1. **Formula (Evaluated Deterministically):**
   $$\text{Dish Available} = (\text{manual\_override} \neq \text{FORCE\_OFF}) \land \forall r \in \text{Recipe}(\text{dish}): (\text{ingredient.stock\_qty} - \text{active\_holds}) \ge r.\text{qty\_required}$$
2. **Triggers that Recalculate Availability:**
   - Order paid (ingredients deducted).
   - Checkout hold created or expired (every 30s cron / on checkout).
   - Chef logs a restock delivery, waste/spoilage, or adjusts a recipe.
   - Chef uses emergency **"86 / Pause Dish"** override (e.g., broken fryer).
3. **Instant Sync:** Any change in `is_available` broadcasts `menu:availability_updated` over WebSockets, immediately graying out or hiding unavailable dishes on every customer's screen.

---

### C. Chef KDS & Spoken Order Alerts (Phone + Desktop)
Designed for a busy kitchen where the chef's hands are occupied:

- **Shift Audio Unlock:** Mobile browsers (iOS Safari / Android Chrome) block audio/speech until a user gesture occurs. The Chef KDS opens with a large **"Start Kitchen Shift (Enable Voice & Screen Wake)"** button that:
  1. Unlocks `AudioContext` and `window.speechSynthesis`.
  2. Requests `navigator.wakeLock.request('screen')` so the chef's phone screen stays awake.
- **Sequential Speech Queue:** When `order:new` arrives via WebSocket:
  1. Plays a crisp kitchen bell chime (`<audio>`).
  2. Enqueues a deterministic template string into a FIFO speech queue (so simultaneous orders never talk over each other):
     > *"New order 42, Table 4. Two Margherita Pizza, extra basil. One Garlic Bread."*
  3. Shows a high-contrast card with elapsed timer (green < 10m, amber 10–20m, red > 20m).
- **One-Click "Order Ready":**
  - Chef taps the large **`ORDER READY`** button on the card.
  - Backend updates status `PREPARING -> READY`, logs `ready_at` timestamp, emits `order:ready` to the customer's live tracker, and sends a Web Push notification to the customer's phone.

---

### D. Automated Seat & Table Booking
- **Zero Double-Booking:** PostgreSQL `btree_gist` exclusion constraint on `(table_id, tstzrange(start_time, end_time))` guarantees overlapping active bookings are rejected at the database level.
- **Two Modes:**
  1. **Advance Seat Booking:** Customer picks party size, date/time, and an available table from the floor plan (optionally pre-ordering & prepaying food for that time slot).
  2. **Walk-In / QR Table Ordering:** Customer scans the QR code on a free table, which auto-selects `table_id` and lets them order & pay immediately.
- **Automated No-Show Release:** A scheduled job runs every minute; if a booked table is not checked in within 15 minutes of `start_time`, the booking is marked `NO_SHOW` and the table becomes available automatically.

---

## 3. Database Schema (PostgreSQL)

```mermaid
erDiagram
    INGREDIENTS ||--o{ RECIPES : "used in"
    MENU_ITEMS ||--o{ RECIPES : "requires"
    MENU_ITEMS ||--o{ ORDER_ITEMS : "ordered as"
    ORDERS ||--|{ ORDER_ITEMS : "contains"
    TABLES ||--o{ SEAT_BOOKINGS : "reserved by"
    TABLES ||--o{ ORDERS : "served at"
    ORDERS ||--o| PAYMENTS : "paid via"
    ORDERS ||--o{ INVENTORY_HOLDS : "locks"

    INGREDIENTS {
        uuid id PK
        string name
        string unit
        decimal stock_qty
        decimal low_stock_threshold
    }
    MENU_ITEMS {
        uuid id PK
        string name
        int price_cents
        boolean is_available
        string manual_override
    }
    RECIPES {
        uuid menu_item_id FK
        uuid ingredient_id FK
        decimal qty_required
    }
    TABLES {
        uuid id PK
        string label
        int capacity
        string qr_token
    }
    SEAT_BOOKINGS {
        uuid id PK
        uuid table_id FK
        timestamp start_time
        timestamp end_time
        string status
    }
    ORDERS {
        uuid id PK
        int order_number
        uuid table_id FK
        string type
        string status
        int total_cents
        timestamp created_at
        timestamp ready_at
    }
```

---

## 4. Monorepo Project Structure

```text
restaurant-direct/
├── pnpm-workspace.yaml
├── package.json
├── docker-compose.yml              # Local PostgreSQL + Redis (optional)
├── packages/
│   ├── shared/                     # Shared TypeScript types, Zod schemas, state machines
│   │   ├── src/types.ts
│   │   ├── src/order-state.ts      # Deterministic status transitions
│   │   └── src/tts-formatter.ts    # Converts Order JSON -> spoken sentence
│   └── db/                         # Drizzle ORM schema, migrations, seed data
│       ├── src/schema.ts
│       └── src/migrate.ts
└── apps/
    ├── api/                        # Fastify + WebSockets + Stripe + Cron
    │   ├── src/routes/
    │   │   ├── menu.ts             # Public menu + live availability
    │   │   ├── checkout.ts         # Atomic hold + Stripe PaymentIntent
    │   │   ├── webhooks.ts         # Stripe webhook -> confirm order & deduct stock
    │   │   ├── bookings.ts         # Seat availability & reservations
    │   │   ├── kitchen.ts          # Chef KDS actions (1-click ready, 86 override)
    │   │   └── inventory.ts        # Restock, spoilage, recipe CRUD
    │   ├── src/services/
    │   │   ├── inventory-engine.ts # Transactional deduction + availability calc
    │   │   └── hold-reaper.ts      # Cron: release expired holds & no-show tables
    │   └── src/ws/
    │       └── socket.ts           # Rooms: "kitchen", "menu-public", "order:{id}"
    └── web/                        # Next.js PWA (Customer + Chef UI)
        ├── public/
        │   ├── manifest.json       # PWA installability
        │   ├── sw.js               # Service Worker for Web Push notifications
        │   └── sounds/chime.mp3    # Kitchen alert chime
        └── src/app/
            ├── (customer)/
            │   ├── page.tsx        # Menu + Cart + Live availability
            │   ├── book/page.tsx   # Interactive seat/table booking
            │   ├── checkout/page.tsx # Stripe Elements (Card/Apple/Google Pay)
            │   └── order/[id]/page.tsx # Live status + "Order Ready" alert
            └── (chef)/
                ├── kds/page.tsx    # Kitchen Display + TTS Speech Queue + 1-Click Ready
                ├── inventory/page.tsx # Auto stock levels, restock & recipe editor
                └── tables/page.tsx # Floor status & QR code generator
```

---

## 5. Implementation Roadmap

1. **Phase 1 — Foundation & Database:** Set up monorepo, PostgreSQL + Drizzle schema, `btree_gist` booking constraint, and seed sample recipes/tables.
2. **Phase 2 — Inventory & Menu Engine:** Implement transactional `inventory-engine.ts` (holds, deductions, automatic `is_available` recalculation) and public menu API.
3. **Phase 3 — Prepay Checkout & Bookings:** Integrate Stripe PaymentIntents + webhook verification, seat booking API, and the background hold/no-show reaper.
4. **Phase 4 — Real-Time Chef KDS & Spoken Alerts:** Build `/kds` PWA view with WebSocket listener, shift audio unlock, FIFO `speechSynthesis` queue, and 1-click `ORDER READY`.
5. **Phase 5 — Customer Live Tracker & Push:** Build `/order/[id]` live status page, Web Push subscription, and QR table code generator.
