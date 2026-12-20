import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";

export interface CreatePaymentInput {
  referenceId: string;
  purpose: "ORDER" | "LATE_FEE";
  amountPaise: number;
  description: string;
  upiId?: string | null;
}

export interface CreatePaymentResult {
  provider: "GATEWAY_UPI" | "MOCK";
  providerPaymentId: string;
  paymentUrl: string;
  upiUri: string;
  qrDataUrl: string;
}

export interface VerifiedWebhookResult {
  providerPaymentId: string;
  status: "CONFIRMED" | "FAILED";
  amountPaise: number;
}

export interface PaymentProvider {
  readonly name: "GATEWAY_UPI" | "MOCK";
  createPaymentIntent(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  verifyWebhook(
    signatureHeader: string | undefined,
    rawBody: string,
  ): VerifiedWebhookResult;
  refundPayment(
    providerPaymentId: string,
    amountPaise: number,
    reason: string,
  ): Promise<{ refundId: string; status: "REFUNDED" }>;
}

function getWebhookSecret(): string {
  return (
    process.env.PAYMENT_WEBHOOK_SECRET ?? "dev-payment-webhook-secret"
  );
}

export function signWebhookPayload(rawBody: string): string {
  return createHmac("sha256", getWebhookSecret())
    .update(rawBody)
    .digest("hex");
}

export class HmacGatewayPaymentProvider implements PaymentProvider {
  readonly name: "GATEWAY_UPI" | "MOCK";

  constructor(mode: "GATEWAY_UPI" | "MOCK" = "MOCK") {
    this.name = mode;
  }

  async createPaymentIntent(
    input: CreatePaymentInput,
  ): Promise<CreatePaymentResult> {
    const providerPaymentId = `pay_${randomUUID().replaceAll("-", "").slice(0, 18)}`;
    const rupees = (input.amountPaise / 100).toFixed(2);
    const vpa = encodeURIComponent(input.upiId || "chef@upi");
    const note = encodeURIComponent(input.description);
    const upiUri = `upi://pay?pa=${vpa}&pn=ChefAndMe&am=${rupees}&cu=INR&tn=${note}&tr=${providerPaymentId}`;
    const qrDataUrl = await QRCode.toDataURL(upiUri, {
      margin: 1,
      width: 280,
    });
    const base = process.env.PUBLIC_BASE_URL ?? "http://localhost:3001";
    const paymentUrl = `${base}/pay/${input.referenceId}?pid=${providerPaymentId}`;

    return {
      provider: this.name,
      providerPaymentId,
      paymentUrl,
      upiUri,
      qrDataUrl,
    };
  }

  verifyWebhook(
    signatureHeader: string | undefined,
    rawBody: string,
  ): VerifiedWebhookResult {
    if (!signatureHeader) {
      throw new Error("Missing x-webhook-signature header");
    }
    const expected = signWebhookPayload(rawBody);
    const actualBuf = Buffer.from(signatureHeader);
    const expectedBuf = Buffer.from(expected);
    if (
      actualBuf.length !== expectedBuf.length ||
      !timingSafeEqual(actualBuf, expectedBuf)
    ) {
      throw new Error("Invalid webhook signature");
    }
    const parsed = JSON.parse(rawBody) as {
      providerPaymentId: string;
      status: "CONFIRMED" | "FAILED";
      amountPaise: number;
    };
    return parsed;
  }

  async refundPayment(
    providerPaymentId: string,
    _amountPaise: number,
    _reason: string,
  ): Promise<{ refundId: string; status: "REFUNDED" }> {
    return {
      refundId: `rfnd_${providerPaymentId.slice(4)}`,
      status: "REFUNDED",
    };
  }
}

export function createPaymentProvider(): PaymentProvider {
  const mode =
    process.env.PAYMENT_PROVIDER === "gateway_upi" ? "GATEWAY_UPI" : "MOCK";
  return new HmacGatewayPaymentProvider(mode);
}
