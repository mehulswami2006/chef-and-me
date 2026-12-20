import type { SpeechOrderInput } from "./types.js";

const NUMBER_WORDS: Record<number, string> = {
  1: "One",
  2: "Two",
  3: "Three",
  4: "Four",
  5: "Five",
  6: "Six",
  7: "Seven",
  8: "Eight",
  9: "Nine",
  10: "Ten",
};

function qtyWord(qty: number): string {
  return NUMBER_WORDS[qty] ?? String(qty);
}

/**
 * Deterministic spoken announcement builder for the kitchen display.
 * Speaks structured allergy badges FIRST so the chef never misses an allergen.
 */
export function formatOrderForSpeech(order: SpeechOrderInput): string {
  const parts: string[] = [];

  if (order.allergyTags.length > 0) {
    const formatted = order.allergyTags
      .map((t) => t.toLowerCase())
      .join(", ");
    parts.push(`Allergy alert: ${formatted}!`);
  }

  const location =
    order.orderType === "DINE_IN_PICKUP" && order.tableLabel
      ? `, ${order.tableLabel}`
      : ", Pickup";
  parts.push(`New order ${order.orderNumber}${location}.`);

  const itemPhrases = order.items.map((item) => {
    const mods =
      item.modifiers && item.modifiers.length > 0
        ? `, ${item.modifiers.join(", ")}`
        : "";
    return `${qtyWord(item.qty)} ${item.name}${mods}`;
  });
  parts.push(`${itemPhrases.join(". ")}.`);

  if (order.notes && order.notes.trim().length > 0) {
    parts.push(`Note: ${order.notes.trim()}.`);
  }

  return parts.join(" ");
}
