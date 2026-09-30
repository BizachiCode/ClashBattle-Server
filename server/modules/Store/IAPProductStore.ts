import fs from "fs";
import path from "path";
import { IAPProductDefinition, IAPRewardDefinition } from "../IAP/IAPTypes.js";

const REWARD_TYPES = new Set<IAPRewardDefinition["type"]>(["currency", "lootbox", "unit_copies"]);

/**
 * Static store for IAP product definitions.
 *
 * Loads Data/iap_products.json, exported from Unity (IAPProductSettings +
 * the RealMoney currency packs of ShopData). DataStore.reloadAll() calls
 * load() on startup and after every /admin/export, and each load REPLACES the
 * product list, so a product removed in Unity stops being sold right away
 * (no restart).
 */
export class IAPProductStore {
  private static products = new Map<string, IAPProductDefinition>();
  private static loaded = false;

  /** Parses the file content; invalid products and rewards are dropped with a warning. */
  static parse(raw: unknown): Map<string, IAPProductDefinition> {
    const result = new Map<string, IAPProductDefinition>();
    const list = raw && typeof raw === "object" ? (raw as { products?: unknown }).products : null;
    if (!Array.isArray(list)) {
      console.error("[IAPProductStore] Invalid format - expected { products: [...] }");
      return result;
    }

    for (const entry of list) {
      const product = entry as Partial<IAPProductDefinition> | null;
      const productId = typeof product?.productId === "string" ? product.productId.trim() : "";
      if (!productId) {
        console.warn("[IAPProductStore] Skipping product with missing productId.");
        continue;
      }

      const rewards: IAPRewardDefinition[] = [];
      for (const r of Array.isArray(product?.rewards) ? product!.rewards : []) {
        const type = String(r?.type ?? "").trim().toLowerCase() as IAPRewardDefinition["type"];
        const id = String(r?.id ?? "").trim();
        const amount = Math.floor(Number(r?.amount));
        if (!REWARD_TYPES.has(type) || !id || !Number.isFinite(amount) || amount <= 0) {
          console.warn(`[IAPProductStore] Product "${productId}": dropped invalid reward ${JSON.stringify(r)}.`);
          continue;
        }
        rewards.push({ type, id, amount });
      }

      if (rewards.length === 0) {
        console.warn(`[IAPProductStore] Product "${productId}" has no valid reward and is not sold.`);
        continue;
      }

      result.set(productId, {
        productId,
        label: typeof product?.label === "string" && product.label.trim() ? product.label : productId,
        rewards,
      });
    }
    return result;
  }

  /** Loads (or reloads) the product definitions. */
  static load(baseDir: string = path.resolve(process.cwd(), "Data")): void {
    const filePath = path.join(baseDir, "iap_products.json");
    IAPProductStore.loaded = true;

    if (!fs.existsSync(filePath)) {
      console.warn("[IAPProductStore] iap_products.json not found - IAP purchases will fail until products are exported from Unity.");
      IAPProductStore.products = new Map();
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
      IAPProductStore.products = IAPProductStore.parse(JSON.parse(raw));
      console.log(`[IAPProductStore] Loaded ${IAPProductStore.products.size} IAP products.`);
    } catch (err) {
      // Keep the previous list: a broken upload must not stop purchases that worked before.
      console.error("[IAPProductStore] Failed to load iap_products.json:", err);
    }
  }

  /** Test hook: replaces the product list. */
  static set(raw: unknown): void {
    IAPProductStore.products = IAPProductStore.parse(raw);
    IAPProductStore.loaded = true;
  }

  /** Returns a product definition by its store product ID, or null if not found. */
  static getProduct(productId: string): IAPProductDefinition | null {
    if (!IAPProductStore.loaded) {
      IAPProductStore.load();
    }
    return IAPProductStore.products.get(productId) ?? null;
  }

  /** Returns all loaded product definitions. */
  static getAllProducts(): IAPProductDefinition[] {
    if (!IAPProductStore.loaded) {
      IAPProductStore.load();
    }
    return Array.from(IAPProductStore.products.values());
  }
}
