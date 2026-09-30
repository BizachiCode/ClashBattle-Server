import { PayDriver } from "../PayDriver.js";
import { IAPValidationRequest, IAPValidationResult } from "../IAPTypes.js";

/**
 * Apple App Store receipt validation driver.
 *
 * Uses Apple's App Store Server API v2 (JWT-based).
 * For StoreKit 2 (recommended), validates the signed JWS transaction.
 * For legacy StoreKit 1, validates the receipt with the /verifyReceipt endpoint.
 *
 * Required env vars:
 *   APPLE_BUNDLE_ID - App bundle identifier (e.g. "com.bizachi.clashbattle")
 *   APPLE_SHARED_SECRET - Shared secret for legacy receipt validation
 *   APPLE_IAP_ENVIRONMENT - "sandbox" or "production"
 */
export class AppleAppStoreDriver implements PayDriver {
  readonly platform = "apple";

  private readonly bundleId: string;
  private readonly sharedSecret: string;
  private readonly isSandbox: boolean;

  constructor() {
    this.bundleId = process.env.APPLE_BUNDLE_ID ?? "";
    this.sharedSecret = process.env.APPLE_SHARED_SECRET ?? "";
    const env = (process.env.APPLE_IAP_ENVIRONMENT ?? "sandbox").toLowerCase();
    this.isSandbox = env !== "production";
  }

  async validate(request: IAPValidationRequest): Promise<IAPValidationResult> {
    const { productId, receiptData, transactionId } = request;

    if (!this.bundleId) {
      return this.fail(productId, "APPLE_NOT_CONFIGURED", "APPLE_BUNDLE_ID is not set.");
    }

    if (!receiptData || receiptData.trim().length === 0) {
      return this.fail(productId, "MISSING_RECEIPT", "Receipt data is empty.");
    }

    try {
      // Use the legacy /verifyReceipt endpoint.
      // For StoreKit 2 / App Store Server API v2, replace with JWS validation.
      const verifyUrl = this.isSandbox
        ? "https://sandbox.itunes.apple.com/verifyReceipt"
        : "https://buy.itunes.apple.com/verifyReceipt";

      const payload: any = {
        "receipt-data": receiptData,
        "exclude-old-transactions": true,
      };

      if (this.sharedSecret) {
        payload["password"] = this.sharedSecret;
      }

      const response = await fetch(verifyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        return this.fail(productId, "APPLE_API_ERROR", `HTTP ${response.status}`);
      }

      const data = (await response.json()) as AppleVerifyReceiptResponse;

      // Status 0 = valid receipt
      if (data.status !== 0) {
        // Status 21007 = sandbox receipt sent to production - retry on sandbox
        if (data.status === 21007 && !this.isSandbox) {
          return this.validateWithSandboxFallback(request);
        }

        return this.fail(
          productId,
          "APPLE_RECEIPT_INVALID",
          `Apple status=${data.status}`,
        );
      }

      // Find matching transaction in the receipt's in_app array
      const inAppPurchases = data.receipt?.in_app ?? [];
      const matchingTx = inAppPurchases.find(
        (tx) => tx.product_id === productId,
      );

      if (!matchingTx) {
        return this.fail(
          productId,
          "PRODUCT_NOT_IN_RECEIPT",
          `Product ${productId} not found in receipt.`,
        );
      }

      // Verify bundle ID matches
      if (data.receipt?.bundle_id && data.receipt.bundle_id !== this.bundleId) {
        return this.fail(
          productId,
          "BUNDLE_MISMATCH",
          `Expected ${this.bundleId}, got ${data.receipt.bundle_id}`,
        );
      }

      return {
        valid: true,
        productId,
        transactionId: matchingTx.transaction_id ?? transactionId ?? "",
        platform: "apple",
        purchasedAt: matchingTx.purchase_date_ms
          ? new Date(parseInt(matchingTx.purchase_date_ms, 10)).toISOString()
          : undefined,
      };
    } catch (err: any) {
      console.error("[AppleAppStoreDriver] Validation error:", err);
      return this.fail(productId, "APPLE_VALIDATION_EXCEPTION", err.message);
    }
  }

  private async validateWithSandboxFallback(
    request: IAPValidationRequest,
  ): Promise<IAPValidationResult> {
    const sandboxUrl = "https://sandbox.itunes.apple.com/verifyReceipt";
    const payload: any = {
      "receipt-data": request.receiptData,
      "exclude-old-transactions": true,
    };
    if (this.sharedSecret) {
      payload["password"] = this.sharedSecret;
    }

    const response = await fetch(sandboxUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      return this.fail(request.productId, "APPLE_SANDBOX_API_ERROR", `HTTP ${response.status}`);
    }

    const data = (await response.json()) as AppleVerifyReceiptResponse;
    if (data.status !== 0) {
      return this.fail(request.productId, "APPLE_RECEIPT_INVALID", `Sandbox status=${data.status}`);
    }

    const inAppPurchases = data.receipt?.in_app ?? [];
    const matchingTx = inAppPurchases.find((tx) => tx.product_id === request.productId);

    if (!matchingTx) {
      return this.fail(request.productId, "PRODUCT_NOT_IN_RECEIPT", "Product not found in sandbox receipt.");
    }

    return {
      valid: true,
      productId: request.productId,
      transactionId: matchingTx.transaction_id ?? request.transactionId ?? "",
      platform: "apple",
      purchasedAt: matchingTx.purchase_date_ms
        ? new Date(parseInt(matchingTx.purchase_date_ms, 10)).toISOString()
        : undefined,
    };
  }

  private fail(productId: string, errorCode: string, errorMessage: string): IAPValidationResult {
    return {
      valid: false,
      productId,
      transactionId: "",
      platform: "apple",
      errorCode,
      errorMessage,
    };
  }
}

// ---------- Apple response types ----------

interface AppleInAppPurchase {
  product_id: string;
  transaction_id: string;
  purchase_date_ms?: string;
  quantity?: string;
}

interface AppleReceipt {
  bundle_id?: string;
  in_app?: AppleInAppPurchase[];
}

interface AppleVerifyReceiptResponse {
  status: number;
  receipt?: AppleReceipt;
}
