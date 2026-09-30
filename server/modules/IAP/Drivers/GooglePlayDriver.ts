import { PayDriver } from "../PayDriver.js";
import { IAPValidationRequest, IAPValidationResult } from "../IAPTypes.js";

/**
 * Google Play Billing receipt validation driver.
 *
 * In production, this calls the Google Play Developer API v3:
 *   GET https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{packageName}/purchases/products/{productId}/tokens/{token}
 *
 * Requires a Google Cloud service account with "androidpublisher" scope.
 * Set env vars: GOOGLE_PLAY_PACKAGE_NAME, GOOGLE_PLAY_SERVICE_ACCOUNT_JSON
 */
export class GooglePlayDriver implements PayDriver {
  readonly platform = "google";

  private readonly packageName: string;
  private readonly serviceAccountJson: string | null;

  constructor() {
    this.packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME ?? "";
    this.serviceAccountJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ?? null;
  }

  async validate(request: IAPValidationRequest): Promise<IAPValidationResult> {
    const { productId, receiptData, transactionId } = request;

    if (!this.packageName) {
      return this.fail(productId, "GOOGLE_PLAY_NOT_CONFIGURED", "GOOGLE_PLAY_PACKAGE_NAME is not set.");
    }

    if (!this.serviceAccountJson) {
      return this.fail(productId, "GOOGLE_PLAY_NOT_CONFIGURED", "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON is not set.");
    }

    if (!receiptData || receiptData.trim().length === 0) {
      return this.fail(productId, "MISSING_PURCHASE_TOKEN", "Purchase token is empty.");
    }

    try {
      const accessToken = await this.getAccessToken();
      const url =
        `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/` +
        `${encodeURIComponent(this.packageName)}/purchases/products/` +
        `${encodeURIComponent(productId)}/tokens/${encodeURIComponent(receiptData)}`;

      const response = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      });

      if (!response.ok) {
        const body = await response.text();
        console.error(`[GooglePlayDriver] API error ${response.status}: ${body}`);
        return this.fail(productId, "GOOGLE_API_ERROR", `HTTP ${response.status}`);
      }

      const data = (await response.json()) as GoogleProductPurchase;

      // purchaseState: 0 = Purchased, 1 = Canceled, 2 = Pending
      if (data.purchaseState !== 0) {
        return this.fail(
          productId,
          "PURCHASE_NOT_COMPLETED",
          `purchaseState=${data.purchaseState}`,
        );
      }

      return {
        valid: true,
        productId,
        transactionId: data.orderId ?? transactionId ?? receiptData,
        platform: "google",
        purchasedAt: data.purchaseTimeMillis
          ? new Date(parseInt(data.purchaseTimeMillis, 10)).toISOString()
          : undefined,
      };
    } catch (err: any) {
      console.error("[GooglePlayDriver] Validation error:", err);
      return this.fail(productId, "GOOGLE_VALIDATION_EXCEPTION", err.message);
    }
  }

  async acknowledge(transactionId: string, receiptData: string): Promise<void> {
    if (!this.packageName || !this.serviceAccountJson) return;

    try {
      const accessToken = await this.getAccessToken();
      // We need the productId for the acknowledge URL - in practice the caller
      // should provide it. For simplicity, we log a warning if this is called
      // without proper context.
      console.warn(
        "[GooglePlayDriver] acknowledge() called - ensure productId is included in a real implementation.",
      );

      // In a full implementation:
      // POST .../purchases/products/{productId}/tokens/{token}:acknowledge
      void accessToken;
      void receiptData;
    } catch (err) {
      console.error("[GooglePlayDriver] Acknowledge error:", err);
    }
  }

  /**
   * Obtains an OAuth2 access token from the service account credentials.
   * In production, use google-auth-library or manually sign a JWT.
   */
  private async getAccessToken(): Promise<string> {
    // This is a simplified placeholder. In production, use:
    //   const { GoogleAuth } = require("google-auth-library");
    //   const auth = new GoogleAuth({ credentials: JSON.parse(this.serviceAccountJson!), scopes: [...] });
    //   const client = await auth.getClient();
    //   const token = await client.getAccessToken();
    //
    // For now, if the env var is a raw access token (dev/testing), use it directly.
    // In production, replace this with proper JWT-based token exchange.
    const parsed = JSON.parse(this.serviceAccountJson!);
    if (parsed.access_token) {
      return parsed.access_token;
    }

    throw new Error(
      "Google Play service account JWT exchange not implemented. " +
      "Install google-auth-library or provide a pre-generated access_token for testing.",
    );
  }

  private fail(productId: string, errorCode: string, errorMessage: string): IAPValidationResult {
    return {
      valid: false,
      productId,
      transactionId: "",
      platform: "google",
      errorCode,
      errorMessage,
    };
  }
}

/** Subset of Google Play Product Purchase response we care about. */
interface GoogleProductPurchase {
  purchaseState: number;
  consumptionState: number;
  orderId?: string;
  purchaseTimeMillis?: string;
  acknowledgementState?: number;
}
