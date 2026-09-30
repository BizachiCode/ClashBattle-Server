import { IAPPlatform } from "./IAPTypes.js";
import { PayDriver } from "./PayDriver.js";
import { GooglePlayDriver } from "./Drivers/GooglePlayDriver.js";
import { AppleAppStoreDriver } from "./Drivers/AppleAppStoreDriver.js";
import { StripeDriver } from "./Drivers/StripeDriver.js";

/**
 * Registry that maps platform identifiers to their PayDriver implementations.
 * Lazily instantiates drivers on first access.
 */
export class PayDriverRegistry {
  private readonly drivers = new Map<IAPPlatform, PayDriver>();

  constructor() {
    // Register built-in drivers
    this.drivers.set("google", new GooglePlayDriver());
    this.drivers.set("apple", new AppleAppStoreDriver());
    this.drivers.set("stripe", new StripeDriver());
  }

  /** Returns the PayDriver for the given platform, or null if unsupported. */
  getDriver(platform: IAPPlatform): PayDriver | null {
    return this.drivers.get(platform) ?? null;
  }

  /** Registers a custom PayDriver (useful for testing or additional platforms). */
  register(platform: IAPPlatform, driver: PayDriver): void {
    this.drivers.set(platform, driver);
  }

  /** Returns all registered platform identifiers. */
  getSupportedPlatforms(): IAPPlatform[] {
    return Array.from(this.drivers.keys());
  }
}

/** Singleton instance. */
let _registry: PayDriverRegistry | null = null;

export function getPayDriverRegistry(): PayDriverRegistry {
  if (!_registry) {
    _registry = new PayDriverRegistry();
  }
  return _registry;
}
