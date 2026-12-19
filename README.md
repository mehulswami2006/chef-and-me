# Chef and Me

A direct, **zero-intermediary** restaurant ordering, table-booking, automated inventory, and kitchen pickup platform connecting customers directly to the chef.

## Key Features
- **Zero Intermediaries:** Customers order, book seats, pay upfront, and pick up their food using a **Pickup QR Code** (1-hour expiry) verified by an automatic counter scanner.
- **Automated Inventory:** Recipe- and modifier-level ingredient tracking automatically enables/disables dishes in real time.
- **Chef-First Controls:** Spoken order alerts (browser TTS), **Start Order** / **Finish Order** / **Take a Break**, and a **1-Device** vs **2+ Devices** mode.
- **Smart Table Management:** Optional **NFC tag** check-in/out (toggled in settings), late arrival warning + Late-Hold Fee, and optional **local offline ML** (`ONNX Runtime` + `YOLOv8n`) camera vacancy precaution (zero cloud AI APIs).

## Ideation & Planning History
- **Initial Architecture:** [docs/project_plan.md](docs/project_plan.md)
- **Free-Tools-Only & Concurrency Hardening:** [docs/project_plan-2.md](docs/project_plan-2.md)
- **Final Blueprint (QR Pickup, Auto-Pay, NFC, Local ML Camera & Device Modes):** [docs/project_plan-3.md](docs/project_plan-3.md)
- **Extended Blueprint (Combo Inventory Sync, Voice Controls & Locked-Down Kiosk Role):** [docs/project_plan-4.md](docs/project_plan-4.md)
