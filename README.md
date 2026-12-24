# Chef and Me

A direct, **zero-intermediary** restaurant ordering, table-booking, automated inventory, and QR-verified kitchen pickup platform connecting customers directly to the chef—without cloud AI APIs.

## Key Features
- **Zero Intermediaries:** Customers book seats, order from a live inventory-synced menu, prepay automatically, and receive a **Pickup QR Code** (valid for 1 hour, with a 45-min reminder) verified at the counter scanner device.
- **Automated Inventory:** Recipe-, modifier-, and combo-level ingredient tracking (`NUMERIC(12,3)` base units + sorted-ID row locking) automatically updates dish availability in real time.
- **Chef-First Controls:** Spoken order alerts via browser TTS (allergy badges spoken *first*, customizable voice & speed), **`Start Order` / `Finish Order` / `Take a Break`**, Bluetooth/foot-pedal shortcuts (`Space`/`Enter`), and **1-Device** (nav tabs) vs **2+ Devices** (separate `/kiosk/scanner`) mode.
- **Smart Table Management:** Optional **NFC tag** check-in/out (toggled in settings), late arrival warning + Late-Hold Fee, and optional **local offline ML** (`ONNX Runtime` + `YOLOv8n`) camera vacancy precaution (zero cloud AI APIs).

## Quickstart (Local Development)

1. Install dependencies:
   ```bash
   npm install
   ```
2. Run migrations & seed (or omit `DATABASE_URL` to use embedded PGlite during tests):
   ```bash
   cp .env.example .env
   npm run db:migrate
   npm run db:seed
   ```
3. Start API and Web PWA in separate terminals:
   ```bash
   npm run dev:api
   npm run dev:web
   ```
4. Open:
   - Customer App: http://localhost:5173
   - Staff / Chef Login: http://localhost:5173/staff/login (Owner `1111`, Chef `2222`, Locked-down Kiosk Scanner `3333`)

## Verification
```bash
npm run build
npm run typecheck
npm test
python3 -m unittest discover -s apps/camera-worker/tests
```

## Ideation & Planning History
- **Initial Architecture:** [docs/project_plan.md](docs/project_plan.md)
- **Free-Tools-Only & Concurrency Hardening:** [docs/project_plan-2.md](docs/project_plan-2.md)
- **Final Blueprint (QR Pickup, Auto-Pay, NFC, Local ML Camera & Device Modes):** [docs/project_plan-3.md](docs/project_plan-3.md)
- **Extended Blueprint (Combo Inventory Sync, Voice Controls & Locked-Down Kiosk Role):** [docs/project_plan-4.md](docs/project_plan-4.md)
