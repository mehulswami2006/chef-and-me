import { describe, expect, it } from "vitest";
import {
  assertOrderTransition,
  canTransitionBookingStatus,
  canTransitionOrderStatus,
  CheckoutSchema,
  formatOrderForSpeech,
} from "../src/index.js";

describe("order state machine", () => {
  it("allows valid forward transitions", () => {
    expect(canTransitionOrderStatus("PENDING_PAYMENT", "PAID")).toBe(true);
    expect(canTransitionOrderStatus("PAID", "PREPARING")).toBe(true);
    expect(canTransitionOrderStatus("PREPARING", "READY")).toBe(true);
    expect(canTransitionOrderStatus("READY", "PICKED_UP")).toBe(true);
  });

  it("rejects skipping steps or reverting terminal states", () => {
    expect(canTransitionOrderStatus("PENDING_PAYMENT", "READY")).toBe(false);
    expect(canTransitionOrderStatus("PICKED_UP", "READY")).toBe(false);
    expect(() => assertOrderTransition("PAID", "READY")).toThrow(
      /Illegal order status transition/,
    );
  });
});

describe("booking state machine", () => {
  it("supports late warning extension and release", () => {
    expect(canTransitionBookingStatus("CONFIRMED", "LATE_WARNING")).toBe(
      true,
    );
    expect(canTransitionBookingStatus("LATE_WARNING", "CONFIRMED")).toBe(true);
    expect(canTransitionBookingStatus("LATE_WARNING", "NO_SHOW")).toBe(true);
    expect(canTransitionBookingStatus("NO_SHOW", "CHECKED_IN")).toBe(false);
  });
});

describe("tts formatter", () => {
  it("speaks allergy alerts first, then order details", () => {
    const text = formatOrderForSpeech({
      orderNumber: 42,
      orderType: "DINE_IN_PICKUP",
      tableLabel: "Table 4",
      allergyTags: ["DAIRY", "NUTS"],
      notes: "extra crispy",
      items: [
        { name: "Margherita Pizza", qty: 2, modifiers: ["Extra Basil"] },
        { name: "Garlic Bread", qty: 1 },
      ],
    });
    expect(text.startsWith("Allergy alert: dairy, nuts!")).toBe(true);
    expect(text).toContain("New order 42, Table 4.");
    expect(text).toContain("Two Margherita Pizza, Extra Basil.");
    expect(text).toContain("One Garlic Bread.");
    expect(text).toContain("Note: extra crispy.");
  });
});

describe("zod schemas", () => {
  it("validates a valid checkout payload", () => {
    const parsed = CheckoutSchema.parse({
      orderType: "PICKUP_ONLY",
      allergyTags: ["GLUTEN"],
      items: [
        {
          menuItemId: "00000000-0000-4000-8000-000000000001",
          qty: 2,
          modifierIds: [],
        },
      ],
    });
    expect(parsed.items[0]?.qty).toBe(2);
  });
});
