export interface SavedOrderRef {
  id: string;
  customerToken: string;
  orderNumber: number;
}

export interface SavedBookingRef {
  id: string;
  bookingToken: string;
  bookingCode: string;
  tableId: string;
  tableLabel: string;
}

const ORDER_KEY = "cm_active_order";
const BOOKING_KEY = "cm_active_booking";

export function saveActiveOrder(ref: SavedOrderRef): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(ref));
  } catch {
    // ignore
  }
}

export function loadActiveOrder(): SavedOrderRef | null {
  try {
    const raw = localStorage.getItem(ORDER_KEY);
    return raw ? (JSON.parse(raw) as SavedOrderRef) : null;
  } catch {
    return null;
  }
}

export function saveActiveBooking(ref: SavedBookingRef): void {
  try {
    localStorage.setItem(BOOKING_KEY, JSON.stringify(ref));
  } catch {
    // ignore
  }
}

export function loadActiveBooking(): SavedBookingRef | null {
  try {
    const raw = localStorage.getItem(BOOKING_KEY);
    return raw ? (JSON.parse(raw) as SavedBookingRef) : null;
  } catch {
    return null;
  }
}

export function clearActiveBooking(): void {
  try {
    localStorage.removeItem(BOOKING_KEY);
  } catch {
    // ignore
  }
}
