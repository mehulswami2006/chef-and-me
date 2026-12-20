import { z } from "zod";
import { ALLERGY_TAGS } from "./types.js";

export const CheckoutItemSchema = z.object({
  menuItemId: z.string().uuid(),
  qty: z.number().int().min(1).max(50),
  modifierIds: z.array(z.string().uuid()).default([]),
});

export const CheckoutSchema = z.object({
  orderType: z.enum(["PICKUP_ONLY", "DINE_IN_PICKUP"]),
  tableId: z.string().uuid().optional().nullable(),
  bookingId: z.string().uuid().optional().nullable(),
  slotStart: z.string().datetime().optional().nullable(),
  partySize: z.number().int().min(1).max(20).optional().nullable(),
  customerName: z.string().trim().max(80).optional().nullable(),
  customerPhone: z.string().trim().max(20).optional().nullable(),
  allergyTags: z.array(z.enum(ALLERGY_TAGS)).default([]),
  notes: z.string().trim().max(300).optional().nullable(),
  items: z.array(CheckoutItemSchema).min(1).max(50),
});

export const CreateBookingSchema = z.object({
  tableId: z.string().uuid(),
  startTime: z.string().datetime(),
  partySize: z.number().int().min(1).max(20),
  customerName: z.string().trim().min(1).max(80),
  customerPhone: z.string().trim().min(6).max(20),
});

export const StockMovementSchema = z.object({
  ingredientId: z.string().uuid(),
  delta: z.number().finite(),
  reason: z.enum(["RESTOCK", "WASTE", "ADJUSTMENT"]),
  note: z.string().trim().max(200).optional(),
});

export const StockTakeSchema = z.object({
  counts: z
    .array(
      z.object({
        ingredientId: z.string().uuid(),
        physicalQty: z.number().nonnegative().finite(),
      }),
    )
    .min(1),
});

export const MenuOverrideSchema = z.object({
  manualOverride: z.enum(["AUTO", "FORCE_OFF"]),
});

export const VerifyPickupQrSchema = z.object({
  qrToken: z.string().min(8).max(256),
});

export const NfcTapSchema = z.object({
  nfcToken: z.string().min(6).max(256),
  bookingId: z.string().uuid().optional().nullable(),
});

export const VacancyResponseSchema = z.object({
  action: z.enum(["STEPPED_AWAY", "FINISHED"]),
  bookingToken: z.string().min(8).max(256),
});

export const CameraVacantSchema = z.object({
  tableId: z.string().uuid(),
  emptySeconds: z.number().nonnegative(),
  personCount: z.number().int().nonnegative(),
});

export const KitchenBreakSchema = z.object({
  kitchenStatus: z.enum(["OPEN", "ON_BREAK", "CLOSED"]),
  breakResumeAt: z.string().datetime().optional().nullable(),
});

export const LoginSchema = z.object({
  pin: z.string().min(4).max(32),
  role: z.enum(["OWNER", "CHEF", "KIOSK"]).optional(),
});

export const UpdateSettingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().min(1).max(60).optional(),
  openTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
  closeTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
  lastOrderCutoffMins: z.number().int().min(0).max(120).optional(),
  gstPercent: z.number().min(0).max(30).optional(),
  upiId: z.string().trim().max(120).optional().nullable(),
  qrImageUrl: z.string().trim().max(500).optional().nullable(),
  chefDeviceCount: z.number().int().min(1).max(5).optional(),
  busyThresholdOrders: z.number().int().min(1).max(100).optional(),
  bookingSlotMins: z.number().int().min(15).max(240).optional(),
  noShowGraceMins: z.number().int().min(5).max(60).optional(),
  paymentHoldMins: z.number().int().min(2).max(30).optional(),
  pickupQrExpiryMins: z.number().int().min(10).max(240).optional(),
  nfcEnabled: z.boolean().optional(),
  lateFeePaise: z.number().int().min(0).max(500000).optional(),
  lateFeeResponseMins: z.number().int().min(1).max(30).optional(),
  lateExtensionMins: z.number().int().min(5).max(60).optional(),
  cameraDetectionEnabled: z.boolean().optional(),
  cameraEmptyConfirmSecs: z.number().int().min(15).max(600).optional(),
  vacancyPromptTimeoutMins: z.number().int().min(2).max(60).optional(),
});
