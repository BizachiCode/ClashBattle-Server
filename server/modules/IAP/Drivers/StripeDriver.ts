import { PayDriver } from "../PayDriver.js";
import { IAPValidationRequest, IAPValidationResult } from "../IAPTypes.js";

/**
 * Stripe payment validation driver for desktop/web purchases.
 *
 * Validates completed Checkout Sessions or PaymentIntents via the Stripe API.
 * The client creates a Checkout Session through your web frontend, and after
 * payment completion, sends the session ID to this endpoint for server-side
 * validation and fulfillment.
 *
 * Required env vars:
 *   STRIPE_SECRET_KEY - Stripe API secret key (sk_test_... or sk_live_...)
 */
export class StripeDriver implements PayDriver {
  readonly platform = "stripe";

  private readonly secretKey: string;
  private readonly apiBase = "https://api.stripe.com/v1";

  constructor() {
    this.secretKey = process.env.STRIPE_SECRET_KEY ?? "";
  }

  async validate(request: IAPValidationRequest): Promise<IAPValidationResult> {
    const { productId, receiptData, transactionId } = request;

    if (!this.secretKey) {
      return this.fail(productId, "STRIPE_NOT_CONFIGURED", "STRIPE_SECRET_KEY is not set.");
    }

    if (!receiptData || receiptData.trim().length === 0) {
      return this.fail(productId, "MISSING_SESSION_ID", "Checkout session or payment intent ID is empty.");
    }

    try {
      // Determine if receiptData is a Checkout Session ID or PaymentIntent ID
      if (receiptData.startsWith("cs_")) {
        return this.validateCheckoutSession(productId, receiptData, transactionId);
      } else if (receiptData.startsWith("pi_")) {
        return this.validatePaymentIntent(productId, receiptData, transactionId);
      } else {
        return this.fail(productId, "INVALID_STRIPE_ID", "Expected cs_ or pi_ prefixed ID.");
      }
    } catch (err: any) {
      console.error("[StripeDriver] Validation error:", err);
      return this.fail(productId, "STRIPE_VALIDATION_EXCEPTION", err.message);
    }
  }

  private async validateCheckoutSession(
    productId: string,
    sessionId: string,
    transactionId?: string,
  ): Promise<IAPValidationResult> {
    const url = `${this.apiBase}/checkout/sessions/${encodeURIComponent(sessionId)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      console.error(`[StripeDriver] Checkout session error ${response.status}: ${body}`);
      return this.fail(productId, "STRIPE_API_ERROR", `HTTP ${response.status}`);
    }

    const session = (await response.json()) as StripeCheckoutSession;

    if (session.payment_status !== "paid") {
      return this.fail(
        productId,
        "PAYMENT_NOT_COMPLETED",
        `payment_status=${session.payment_status}`,
      );
    }

    // Validate that the session metadata contains the expected product ID
    const metaProductId = session.metadata?.product_id;
    if (metaProductId && metaProductId !== productId) {
      return this.fail(
        productId,
        "PRODUCT_MISMATCH",
        `Session product_id=${metaProductId}, expected=${productId}`,
      );
    }

    const paymentIntentId =
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id;

    return {
      valid: true,
      productId,
      transactionId: paymentIntentId ?? transactionId ?? sessionId,
      platform: "stripe",
      purchasedAt: session.created
        ? new Date(session.created * 1000).toISOString()
        : undefined,
    };
  }

  private async validatePaymentIntent(
    productId: string,
    paymentIntentId: string,
    transactionId?: string,
  ): Promise<IAPValidationResult> {
    const url = `${this.apiBase}/payment_intents/${encodeURIComponent(paymentIntentId)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
      },
    });

    if (!response.ok) {
      const body = await response.text();
      console.error(`[StripeDriver] PaymentIntent error ${response.status}: ${body}`);
      return this.fail(productId, "STRIPE_API_ERROR", `HTTP ${response.status}`);
    }

    const intent = (await response.json()) as StripePaymentIntent;

    if (intent.status !== "succeeded") {
      return this.fail(
        productId,
        "PAYMENT_NOT_COMPLETED",
        `status=${intent.status}`,
      );
    }

    const metaProductId = intent.metadata?.product_id;
    if (metaProductId && metaProductId !== productId) {
      return this.fail(
        productId,
        "PRODUCT_MISMATCH",
        `Intent product_id=${metaProductId}, expected=${productId}`,
      );
    }

    return {
      valid: true,
      productId,
      transactionId: transactionId ?? paymentIntentId,
      platform: "stripe",
      purchasedAt: intent.created
        ? new Date(intent.created * 1000).toISOString()
        : undefined,
    };
  }

  private fail(productId: string, errorCode: string, errorMessage: string): IAPValidationResult {
    return {
      valid: false,
      productId,
      transactionId: "",
      platform: "stripe",
      errorCode,
      errorMessage,
    };
  }
}

// ---------- Stripe response types (subset) ----------

interface StripeCheckoutSession {
  id: string;
  payment_status: string;
  payment_intent?: string | { id: string };
  metadata?: Record<string, string>;
  created?: number;
}

interface StripePaymentIntent {
  id: string;
  status: string;
  metadata?: Record<string, string>;
  created?: number;
}
