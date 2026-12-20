import type { OrderStatus } from "./types.js";

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ["PAID", "EXPIRED", "CANCELLED"],
  PAID: ["PREPARING", "CANCELLED", "REFUND_REQUIRED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["PICKED_UP", "EXPIRED"],
  PICKED_UP: [],
  EXPIRED: ["PAID", "REFUND_REQUIRED"],
  CANCELLED: [],
  REFUND_REQUIRED: ["CANCELLED"],
};

export function canTransitionOrderStatus(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

export function assertOrderTransition(
  from: OrderStatus,
  to: OrderStatus,
): void {
  if (!canTransitionOrderStatus(from, to)) {
    throw new Error(`Illegal order status transition: ${from} -> ${to}`);
  }
}
