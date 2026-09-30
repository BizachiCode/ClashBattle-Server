import { LootboxRollResultDTO } from "../DTOs/LootboxDTO.js";

/**
 * Supported IAP payment platforms.
 */
export type IAPPlatform = "google" | "apple" | "stripe";

/**
 * Request from the client to validate and fulfill an IAP purchase.
 */
export interface IAPValidationRequest {
  /** Platform where the purchase was made. */
  platform: IAPPlatform;

  /** Product ID as defined in the store (e.g. "com.bizachi.clash.gems_500"). */
  productId: string;

  /**
   * Platform-specific receipt/token:
   * - Google: purchaseToken from BillingClient
   * - Apple: base64 receipt data from StoreKit
   * - Stripe: Checkout Session ID or PaymentIntent ID
   */
  receiptData: string;

  /**
   * Optional transaction ID for idempotency checks.
   * - Google: orderId
   * - Apple: transactionId
   * - Stripe: payment_intent ID
   */
  transactionId?: string;
}

/**
 * Result returned by a PayDriver after validating a receipt.
 */
export interface IAPValidationResult {
  /** Whether the receipt/token is valid and the purchase was successful. */
  valid: boolean;

  /** Product ID confirmed by the store (must match request). */
  productId: string;

  /** Unique transaction/order ID from the store. */
  transactionId: string;

  /** Platform that validated this purchase. */
  platform: IAPPlatform;

  /** ISO timestamp of the purchase as reported by the store. */
  purchasedAt?: string;

  /** Human-readable error when valid === false. */
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Result returned to the client after successful IAP fulfillment.
 */
export interface IAPPurchaseResultDTO {
  /** Transaction ID for client reference. */
  transactionId: string;

  /** Product ID that was fulfilled. */
  productId: string;

  /** Platform used. */
  platform: IAPPlatform;

  /** What was granted (e.g. currency, lootbox, etc.). */
  grantedItems: IAPGrantedItem[];
}

/**
 * A single item granted as part of an IAP fulfillment.
 */
export interface IAPGrantedItem {
  type: "currency" | "lootbox" | "unit_copies";
  id: string;
  amount: number;
  /** New balance after grant (for currency). */
  newBalance?: number;
  /** Total copies owned after the grant (for unit_copies), so the client can set it. */
  totalCopies?: number;
  /** One roll per opened lootbox (for lootbox), so the client can play the chest opening. */
  lootboxRolls?: LootboxRollResultDTO[];
}

/**
 * Server-side product definition mapping store product IDs to rewards.
 * Loaded from iap_products.json or configured in code.
 */
export interface IAPProductDefinition {
  /** Store product ID (e.g. "com.bizachi.clash.gems_500"). */
  productId: string;

  /** Human-readable label for logs. */
  label: string;

  /** Rewards granted on successful purchase. */
  rewards: IAPRewardDefinition[];
}

export interface IAPRewardDefinition {
  type: "currency" | "lootbox" | "unit_copies";
  /** Currency ID, lootbox ID, or unit ID depending on type. */
  id: string;
  amount: number;
}
