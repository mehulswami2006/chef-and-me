# Direct Chef-to-Customer Restaurant App — Architecture & Project Plan (Free-Tools-Only)

A **100% deterministic, zero-AI** platform that removes intermediaries (waiters, cashiers, manual POS) between customer and chef. Customers book seats, pay upfront, and get live "order ready" alerts. The kitchen hears spoken order announcements on phone or desktop, and dish availability updates automatically from real-time ingredient inventory.

**Design rules for this version**
1. Every tool, library, and service is open source or has a permanent free tier. No trials, no credit-card-gated "free" plans where avoidable.
2. Fewer moving parts: one backend process, one database, one static frontend. No Redis, no queue service, no separate WebSocket host.
3. Money handling is behind an interface, because payment processing is the one area where "free" is impossible for card payments (see §6).
4. The kitchen must keep working when the internet blinks.

---

## 1. System Architecture

A single responsive **PWA** (React + Vite) served by the same Fastify process that runs the API and WebSockets. One codebase serves customer phones, chef phones, and desktop.

```mermaid
flowchart LR
    subgraph Clients ["Clients (Desktop & Mobile PWA)"]
        C["Customer App\n(Menu, Booking, Prepay, Live Tracker)"]
        K["Chef KDS App\n(Order Queue, 1-Click Ready, Spoken TTS)"]
    end

    subgraph Server ["Single Server (Node.js + TypeScript)"]
        CADDY["Caddy\nAuto-HTTPS (Let's Encrypt)"]
        API["Fastify REST API\n+ static PWA files"]
        WS["Socket.IO\nReal-time events"]
        INV["Inventory Engine\n(deterministic)"]
        JOBS["pg-boss / in-process jobs\nHold expiry, no-show, backups"]
    end

    subgraph Data ["Data & Optional Services"]
        DB[("PostgreSQL\nACID + LISTEN/NOTIFY")]
        PAY["PaymentProvider interface\nUPI link (free) | Gateway (optional)"]
        PUSH["Web Push (VAPID)\nfree, no vendor"]
    end

    C <-->|HTTPS| CADDY
    K <-->|HTTPS| CADDY
    CADDY --> API
    CADDY --> WS
    API --> INV
    API <--> DB
    INV <--> DB
    JOBS <--> DB
    API <--> PAY
    API --> PUSH
```

### Free Tech Stack
| Layer | Technology | License / Cost | Notes |
| :--- | :--- | :--- | :--- |
| **Frontend** | **React + Vite + TypeScript + Tailwind CSS**, `vite-plugin-pwa` | MIT, free | Replaces Next.js. A PWA needs no server-side rendering, and static files can be served by Fastify or Cloudflare Pages. This also avoids Vercel Hobby's non-commercial-use restriction. |
| **Backend** | **Fastify + TypeScript**, **Socket.IO** | MIT, free | One process handles REST and WebSockets. |
| **Database** | **PostgreSQL 16** + **Drizzle ORM** | Open source, free | Self-host in Docker, or use a free managed tier (see §7). |
| **Background jobs** | **pg-boss** (Postgres-backed queue) | MIT, free | Replaces Redis and cron. Retries and scheduling are persisted in the DB you already have. |
| **Real-time fan-out** | Socket.IO rooms + Postgres `LISTEN/NOTIFY` | Free | `NOTIFY` makes it easy to scale to 2+ server processes later without Redis. |
| **Validation / shared types** | **Zod**, shared TS package | MIT, free | One schema for API, DB inserts, and UI forms. |
| **Spoken alerts** | **Web Speech API** (`speechSynthesis`) + Web Audio chime | Built into browsers, free | No AI, no API calls. Voice quality depends on the device's installed voices. |
| **Notifications** | **Socket.IO** (foreground) + **Web Push / VAPID** (background) via `web-push` npm | Free, no vendor | Avoids Firebase and OneSignal entirely. |
| **Auth** | Customers: signed order-token links, no account needed. Staff: **argon2** password + PIN, JWT in httpOnly cookie | Free | No Auth0/Clerk. |
| **HTTPS / reverse proxy** | **Caddy** | Apache-2.0, free | Automatic Let's Encrypt certificates. |
| **Domain** | Any cheap domain, or free subdomain via DuckDNS / Cloudflare DNS | Free subdomain; custom domain is the one unavoidable ~₹800/yr | Web Push and wake-lock require HTTPS. |
| **Hosting** | See §7 | Free tiers | |
| **CI/CD** | **GitHub Actions** | Free for public repos; ~2,000 min/mo for private | Lint, test, build, deploy over SSH. |
| **Testing** | **Vitest**, **Playwright**, **Testcontainers** (real Postgres in tests) | Free | Concurrency tests run against real Postgres. |
| **Monitoring** | **Uptime Kuma** (self-hosted), **pino** logs, Postgres `pg_stat_statements` | Free | Alerts to a free Telegram bot or email. |
| **Backups** | `pg_dump` via job → encrypted → **Cloudflare R2** free tier (or a second free-tier storage) | Free within limits | Free tiers change, so verify current limits before relying on them. |
| **QR codes** | `qrcode` npm package, generated server-side | MIT, free | |
| **Dev environment** | Docker Compose, pnpm workspaces | Free | |

---

## 2. Core Automated Workflows (Zero AI)

### A. Pay-First & Atomic Inventory Hold Flow
Customers cannot send an order to the kitchen without paying first. A short-lived **inventory hold** prevents two customers from paying for the last portion.

```mermaid
sequenceDiagram
    actor Customer
    participant API as Backend API
    participant DB as PostgreSQL
    participant Pay as PaymentProvider
    actor Chef as Chef Phone / KDS

    Customer->>API: POST /checkout (cart, seat/takeaway, Idempotency-Key)
    API->>DB: BEGIN (lock ingredient rows in sorted id order)
    alt Insufficient stock or seat taken
        DB-->>API: Rollback
        API-->>Customer: 409 Conflict (fresh availability)
    else Available
        DB-->>API: Create 5-min InventoryHold + SeatHold + PENDING_PAYMENT order
        API->>Pay: createPayment(order, amount)
        Pay-->>API: payment reference / link / QR
        API-->>Customer: Pay screen + countdown
    end

    Customer->>Pay: Pay
    Pay->>API: Verified confirmation (webhook or verified status poll)
    API->>DB: Idempotently: Hold -> Confirmed Order, deduct ingredients, log order_event
    API->>DB: Recalculate affected is_available
    API-->>Chef: WS "order:new" (chime + spoken TTS)
    API-->>Customer: WS "order:confirmed" and "menu:availability_updated" to all
```

> [!IMPORTANT]
> **Late payment after hold expiry:** the confirmation handler re-checks stock inside a transaction. If another customer took the last portion, it marks the order `REFUND_REQUIRED`, notifies the customer, and, depending on provider, auto-refunds (gateway) or queues a refund task for the owner (UPI).

**Reliability rules**
- **Idempotency:** `checkout` requires an `Idempotency-Key`, and payment confirmations are de-duplicated by `provider_payment_id` (unique index). Retries and duplicate webhooks never double-deduct stock.
- **Deadlock avoidance:** always lock ingredient rows in ascending `id` order.
- **Hold lifetime:** the hold timer starts when the payment screen opens, and extends once (+3 min) if the provider reports the payment is "processing".
- **Outbox pattern:** realtime events are written to an `outbox` table in the same transaction as the state change, then emitted after commit. A crash can't lose "order:new".

---

### B. Automated Inventory & Dish Availability Engine
Every dish is linked to exact ingredient quantities through `recipes`. No manual in-stock toggling is needed during normal service.

1. **Formula (deterministic):**
   $$\text{Dish Available} = (\text{manual\_override} \neq \text{FORCE\_OFF}) \land \forall r \in \text{Recipe}(\text{dish}): (\text{ingredient.stock\_qty} - \text{active\_holds}) \ge r.\text{qty\_required}$$
2. **Recalculation triggers:** order confirmed, hold created or expired, restock / waste / recipe edit, chef "86 / Pause Dish".
3. **Instant sync:** any `is_available` change broadcasts `menu:availability_updated`, graying out dishes on every customer screen.
4. **Additional inventory controls:**
   - **Low-stock alerts:** when stock drops below `low_stock_threshold`, show a banner on the KDS and send the owner a Web Push.
   - **Units:** store all quantities in base units (g, ml, pcs) as `NUMERIC(12,3)` to avoid float drift.
   - **Stock audit trail:** every change writes a `stock_movements` row (`reason`: ORDER, RESTOCK, WASTE, ADJUSTMENT, REFUND_RESTORE).
   - **Cancelled / refunded orders:** the chef chooses "return ingredients to stock" or "log as waste" depending on whether the food was already cooked.
   - **Daily stock-take screen:** the chef can enter the real physical count, and the system records the variance.

---

### C. Chef KDS & Spoken Order Alerts (Phone + Desktop)
- **Shift audio unlock:** a large **"Start Kitchen Shift"** button unlocks `AudioContext` and `speechSynthesis`, and requests `navigator.wakeLock.request('screen')`. If wake lock is unsupported, it falls back to a tiny looping silent video (NoSleep.js-style trick, MIT).
- **Sequential speech queue:** a FIFO queue ensures orders never talk over each other. Template example: *"New order 42, Table 4. Two Margherita Pizza, extra basil. One Garlic Bread."*
- **Repeat until acknowledged:** unacknowledged orders re-chime every 60 s, so a missed order isn't silently lost.
- **Offline / reconnect safety:** on socket reconnect the KDS requests `GET /kitchen/orders?since=<last_seen_event_id>`, so any missed `order:new` events are replayed and announced. A red "OFFLINE" banner appears after 10 s without a heartbeat.
- **Order card:** high-contrast, with elapsed timer (green < 10 m, amber 10–20 m, red > 20 m), allergy/notes shown in bold.
- **Order states:** `PENDING_PAYMENT → PAID → PREPARING → READY → COLLECTED`, plus `CANCELLED` and `REFUND_REQUIRED`. All transitions live in `shared/order-state.ts` and are rejected server-side if illegal.
- **One-click Ready:** updates the status, logs `ready_at`, emits `order:ready`, and sends Web Push to the customer.
- **Printer fallback (optional, free):** a browser print stylesheet for a kitchen ticket on any thermal printer through the OS print dialog.
- **Note on iOS:** Web Push on iPhone only works after the PWA is installed to the home screen (iOS 16.4+). The customer page shows a short "Add to Home Screen" prompt, and falls back to the in-page live tracker plus a vibrate/sound alert.

---

### D. Automated Seat & Table Booking
- **Zero double-booking:** a `btree_gist` exclusion constraint on `(table_id, tstzrange(start_time, end_time))` filtered to active statuses rejects overlaps at the database level. Seat *holds* during checkout live in the same table with status `HELD` and an expiry.
- **Two modes:** advance booking (optional pre-order and prepay) and walk-in QR table ordering (`qr_token` is random and rotatable by the owner).
- **No-show release:** a pg-boss job runs every minute. A booking not checked in within 15 minutes of `start_time` becomes `NO_SHOW`.
- **Cancellation policy:** the owner sets a cancellation window (for example, free cancellation up to 2 h before). Prepaid food on a no-show is handled by a configurable rule: refund, credit, or forfeit.
- **Check-in:** the customer taps "I've arrived" in the app, or the chef scans/enters the booking code.
- **Time zone:** store `timestamptz` in UTC and render in the restaurant's configured zone (`Asia/Kolkata`).

---

## 3. Database Schema (PostgreSQL)

This revision adds the tables referenced earlier (`payments`, holds) and others needed for correctness.

```mermaid
erDiagram
    INGREDIENTS ||--o{ RECIPES : "used in"
    INGREDIENTS ||--o{ STOCK_MOVEMENTS : "changes"
    MENU_ITEMS ||--o{ RECIPES : "requires"
    MENU_ITEMS ||--o{ ORDER_ITEMS : "ordered as"
    ORDERS ||--|{ ORDER_ITEMS : "contains"
    ORDERS ||--o{ ORDER_EVENTS : "audit log"
    ORDERS ||--o{ PAYMENTS : "paid via"
    ORDERS ||--o{ INVENTORY_HOLDS : "locks"
    TABLES ||--o{ SEAT_BOOKINGS : "reserved by"
    TABLES ||--o{ ORDERS : "served at"
    STAFF ||--o{ ORDER_EVENTS : "performed by"

    INGREDIENTS { uuid id PK
        text name
        text base_unit
        numeric stock_qty
        numeric low_stock_threshold }
    MENU_ITEMS { uuid id PK
        text name
        int price_paise
        bool is_available
        text manual_override }
    RECIPES { uuid menu_item_id FK
        uuid ingredient_id FK
        numeric qty_required }
    TABLES { uuid id PK
        text label
        int capacity
        text qr_token }
    SEAT_BOOKINGS { uuid id PK
        uuid table_id FK
        timestamptz start_time
        timestamptz end_time
        text status
        timestamptz hold_expires_at }
    ORDERS { uuid id PK
        int order_number
        date business_date
        uuid table_id FK
        text type
        text status
        int subtotal_paise
        int tax_paise
        int total_paise
        text notes
        timestamptz created_at
        timestamptz ready_at }
    ORDER_ITEMS { uuid id PK
        uuid order_id FK
        uuid menu_item_id FK
        int qty
        int unit_price_paise
        text modifiers }
    PAYMENTS { uuid id PK
        uuid order_id FK
        text provider
        text provider_payment_id UK
        int amount_paise
        text status }
    INVENTORY_HOLDS { uuid id PK
        uuid order_id FK
        uuid ingredient_id FK
        numeric qty
        timestamptz expires_at }
    STOCK_MOVEMENTS { uuid id PK
        uuid ingredient_id FK
        numeric delta
        text reason
        uuid ref_id }
    ORDER_EVENTS { bigint id PK
        uuid order_id FK
        text event
        uuid staff_id FK
        timestamptz at }
    STAFF { uuid id PK
        text name
        text role
        text pin_hash }
```

**Schema notes**
- Money is stored as **integer paise** (not floats). Prices snapshot into `order_items.unit_price_paise` so later menu edits never change past orders.
- `order_number` resets per `business_date` (a unique `(business_date, order_number)` constraint, allocated with a per-day counter row).
- `ORDER_EVENTS` is append-only and doubles as the replay source for the KDS.
- Tax (GST) is computed from a configurable rate and shown on the receipt. Check current GST rules for your restaurant category.

---

## 4. Monorepo Project Structure

```text
restaurant-direct/
├── pnpm-workspace.yaml
├── package.json
├── docker-compose.yml              # Postgres + Caddy (+ Uptime Kuma)
├── Caddyfile
├── .github/workflows/ci.yml        # lint, typecheck, test, build, deploy
├── packages/
│   ├── shared/                     # Types, Zod schemas, state machines
│   │   ├── src/types.ts
│   │   ├── src/order-state.ts
│   │   └── src/tts-formatter.ts
│   └── db/                         # Drizzle schema, migrations, seeds
│       ├── src/schema.ts
│       ├── src/migrate.ts
│       └── src/seed.ts
└── apps/
    ├── api/                        # Fastify + Socket.IO + pg-boss
    │   ├── src/routes/
    │   │   ├── menu.ts
    │   │   ├── checkout.ts
    │   │   ├── payments.ts         # provider confirmations / webhooks
    │   │   ├── bookings.ts
    │   │   ├── kitchen.ts          # ready, 86 override, replay
    │   │   ├── inventory.ts
    │   │   └── auth.ts             # staff login, PIN
    │   ├── src/services/
    │   │   ├── inventory-engine.ts
    │   │   ├── payment-provider.ts # interface + upi.ts + gateway.ts
    │   │   ├── outbox.ts
    │   │   └── jobs.ts             # hold reaper, no-show, backup
    │   └── src/ws/socket.ts        # rooms: kitchen, menu-public, order:{id}
    └── web/                        # React + Vite PWA
        ├── public/
        │   ├── manifest.webmanifest
        │   └── sounds/chime.mp3
        └── src/
            ├── sw.ts               # service worker: push + offline shell
            ├── customer/           # menu, book, checkout, order tracker
            └── chef/               # kds, inventory, tables, reports
```

---

## 5. Security & Compliance Checklist (all free)
- HTTPS only, HSTS, `@fastify/helmet`, `@fastify/rate-limit` on checkout and login.
- Staff routes guarded by role (`OWNER`, `CHEF`); customers get an unguessable order token in the URL, with no PII stored beyond an optional name or phone.
- Zod validation on every request body; parameterized queries only (Drizzle).
- Webhook and payment confirmations verified by signature or by server-side status lookup, never trusted from the browser.
- Secrets in environment variables (`.env` out of git; GitHub Actions secrets for deploy).
- Daily encrypted backups with a **monthly restore test**.
- If you store customer phone numbers, follow India's DPDP Act basics: collect the minimum, state the purpose, and allow deletion.
- Display your FSSAI license number on receipts and the menu page where required.

---

## 6. Payments Without Paying a Vendor (honest options)

Card processing is never truly free because networks and banks charge. The plan hides this behind a `PaymentProvider` interface so you can choose per deployment.

| Mode | Cost | How verification works | Best for |
| :--- | :--- | :--- | :--- |
| **A. UPI direct (default, free)** | ₹0 platform cost, since UPI merchant payments currently carry no MDR | The app shows a UPI deep link and QR with the exact amount and a unique order reference in the note. Confirmation is **one tap by the chef/owner** from the bank/UPI app notification, which moves the order to `PAID`. | Single restaurant, low volume |
| **B. Gateway, pay-as-you-go (optional)** | No monthly fee, but a per-transaction fee (verify the current rates of Razorpay, Cashfree, PhonePe PG, or Stripe) | Signed webhooks give fully automatic, cryptographically verified confirmation. | When you want true zero-touch prepay |
| **C. Cash on collect (fallback)** | ₹0 | The chef marks as paid at handover; not pay-first. | Outages, edge cases |

Mode A trades full automation for zero cost: the "no intermediary" promise still holds for staff, but a human confirms each payment. To reduce fraud in mode A, show a countdown and the order number prominently, and optionally require the customer to enter the UPI transaction ID for matching. Mode B restores a fully automatic flow if volume justifies the fee.

---

## 7. Free Hosting Options

Free tiers change often, so verify the current limits before committing.

| Option | What you get | Watch out for |
| :--- | :--- | :--- |
| **Oracle Cloud Always Free VM** (recommended) | An always-on VM that runs Docker (API + Postgres + Caddy) and can host Uptime Kuma | Account signup needs a card for verification, capacity in some regions is limited, and idle instances may be reclaimed. Keep backups off-box. |
| **Own hardware at the restaurant** (Raspberry Pi, old laptop, mini-PC) | Zero hosting cost and local-network speed | Needs a UPS, stable internet, and a tunnel (**Cloudflare Tunnel**, free) for public HTTPS. |
| **Managed free Postgres** (Neon, Supabase) | Zero database admin | Free tiers pause or sleep when idle, and the first request after a pause is slow. Don't use this for a live kitchen unless you add a keep-alive. |
| **Static frontend on Cloudflare Pages** | Free CDN for the PWA files | Optional; Fastify can serve them directly. |

**Recommended free setup:** one Oracle Always Free VM running `docker compose up` (Caddy + API + Postgres + Uptime Kuma), nightly `pg_dump` to Cloudflare R2, and a free subdomain or a low-cost domain.

---

## 8. Implementation Roadmap

1. **Phase 1 — Foundation & Database:** monorepo, Docker Compose, Drizzle schema (including payments, holds, events), `btree_gist` constraint, seed data, CI pipeline.
2. **Phase 2 — Inventory & Menu Engine:** transactional `inventory-engine.ts`, stock movements, availability recalculation, public menu API. **Write concurrency tests first** (100 parallel checkouts for 5 remaining portions must yield exactly 5 successes).
3. **Phase 3 — Checkout, Payments & Bookings:** `PaymentProvider` interface with UPI mode, idempotent confirmation, refund-required flow, booking API, pg-boss reaper jobs.
4. **Phase 4 — Chef KDS:** WebSocket listener, shift unlock, FIFO speech queue, repeat-until-acknowledged, reconnect replay, one-click ready, 86 override, low-stock alerts.
5. **Phase 5 — Customer Tracker & Push:** live status page, Web Push (VAPID), iOS install prompt, QR generator with rotatable tokens.
6. **Phase 6 — Hardening & Launch:** staff auth and roles, rate limiting, backups + restore drill, Uptime Kuma alerts, load test, a dry-run service with real staff, and an optional gateway provider (mode B).

## 9. Key Risks & Mitigations
| Risk | Mitigation |
| :--- | :--- |
| Chef misses an order (silent phone, dropped connection) | Repeat chime until acknowledged, offline banner, event replay on reconnect |
| Double-selling stock | Row locking in sorted order, holds, concurrency tests |
| Duplicate payment confirmations | Unique `provider_payment_id`, idempotent handler |
| Free hosting goes down or sleeps | Prefer an always-on VM, Uptime Kuma alerts, tested restore, cash fallback |
| Recipe quantities inaccurate | Daily stock-take with variance report, waste logging |
| Browser voice differs per device | Test on the actual kitchen device in Phase 4, and keep the chime plus visual card as the primary signal |
