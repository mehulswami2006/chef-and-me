import type { BookingStatus, TableStatus } from "./types.js";

export const BOOKING_TRANSITIONS: Record<
  BookingStatus,
  readonly BookingStatus[]
> = {
  HELD: ["CONFIRMED", "CANCELLED", "NO_SHOW"],
  CONFIRMED: ["CHECKED_IN", "LATE_WARNING", "CANCELLED", "NO_SHOW"],
  LATE_WARNING: ["CONFIRMED", "CHECKED_IN", "NO_SHOW", "CANCELLED"],
  CHECKED_IN: ["COMPLETED"],
  NO_SHOW: [],
  COMPLETED: [],
  CANCELLED: [],
};

export const TABLE_TRANSITIONS: Record<TableStatus, readonly TableStatus[]> = {
  AVAILABLE: ["RESERVED", "OCCUPIED"],
  RESERVED: ["OCCUPIED", "AVAILABLE"],
  OCCUPIED: ["AVAILABLE"],
};

export function canTransitionBookingStatus(
  from: BookingStatus,
  to: BookingStatus,
): boolean {
  return BOOKING_TRANSITIONS[from].includes(to);
}

export function assertBookingTransition(
  from: BookingStatus,
  to: BookingStatus,
): void {
  if (!canTransitionBookingStatus(from, to)) {
    throw new Error(`Illegal booking status transition: ${from} -> ${to}`);
  }
}

export function canTransitionTableStatus(
  from: TableStatus,
  to: TableStatus,
): boolean {
  return TABLE_TRANSITIONS[from].includes(to);
}
