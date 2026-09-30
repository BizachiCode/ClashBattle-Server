import { IAPValidationRequest, IAPValidationResult } from "./IAPTypes.js";

/**
 * Abstract interface for platform-specific IAP receipt validation.
 * Each platform (Google Play, Apple App Store, Stripe) implements this.
 */
export interface PayDriver {
  /** Platform identifier. */
  readonly platform: string;

  /**
   * Validates a purchase receipt/token against the platform's API.
   * Returns a result indicating whether the purchase is valid and its details.
   */
  validate(request: IAPValidationRequest): Promise<IAPValidationResult>;

  /**
   * Optional: Acknowledge/consume a purchase after fulfillment.
   * Required by Google Play (must acknowledge within 3 days or purchase is refunded).
   * No-op for platforms that don't require acknowledgment.
   */
  acknowledge?(transactionId: string, receiptData: string): Promise<void>;
}
