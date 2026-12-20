export type KitchenStatus = "OPEN" | "ON_BREAK" | "CLOSED";

export type OrderType = "PICKUP_ONLY" | "DINE_IN_PICKUP";

export type OrderStatus =
  | "PENDING_PAYMENT"
  | "PAID"
  | "PREPARING"
  | "READY"
  | "PICKED_UP"
  | "EXPIRED"
  | "CANCELLED"
  | "REFUND_REQUIRED";

export type ManualOverride = "AUTO" | "FORCE_OFF";

export type TableStatus = "AVAILABLE" | "RESERVED" | "OCCUPIED";

export type BookingStatus =
  | "HELD"
  | "CONFIRMED"
  | "CHECKED_IN"
  | "LATE_WARNING"
  | "NO_SHOW"
  | "COMPLETED"
  | "CANCELLED";

export type StaffRole = "OWNER" | "CHEF" | "KIOSK";

export type BaseUnit = "g" | "ml" | "pcs";

export type StockMovementReason =
  | "ORDER"
  | "RESTOCK"
  | "WASTE"
  | "ADJUSTMENT"
  | "REFUND_RESTORE";

export const ALLERGY_TAGS = [
  "NUTS",
  "DAIRY",
  "GLUTEN",
  "SHELLFISH",
  "SOY",
  "EGGS",
] as const;

export type AllergyTag = (typeof ALLERGY_TAGS)[number];

export interface CameraRoi {
  x: number;
  y: number;
  w: number;
  h: number;
  emptyBaselineHash?: string;
}

export interface SpeechOrderItem {
  name: string;
  qty: number;
  modifiers?: string[];
}

export interface SpeechOrderInput {
  orderNumber: number;
  tableLabel?: string | null;
  orderType: OrderType;
  allergyTags: string[];
  notes?: string | null;
  items: SpeechOrderItem[];
}

export interface VerifiedPickupPayload {
  orderId: string;
  orderNumber: number;
  tableLabel: string | null;
  orderType: OrderType;
  allergyTags: string[];
  notes: string | null;
  items: Array<{
    name: string;
    qty: number;
    modifiers: string[];
  }>;
  verifiedAt: string;
}
