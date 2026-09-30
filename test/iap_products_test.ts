import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";

import { IAPProductStore } from "../server/modules/Store/IAPProductStore.js";

function writeProducts(dir: string, products: unknown[]): void {
  fs.writeFileSync(path.join(dir, "iap_products.json"), JSON.stringify({ products }), "utf-8");
}

describe("IAPProductStore (iap_products.json exported from Unity)", () => {
  after(() => IAPProductStore.set({ products: [] }));

  it("a reload replaces the list (a removed product stops being sold)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-iap-"));
    writeProducts(dir, [
      { productId: "gems_80", label: "80", rewards: [{ type: "currency", id: "DM", amount: 80 }] },
      { productId: "old_pack", label: "old", rewards: [{ type: "currency", id: "GO", amount: 1 }] },
    ]);
    IAPProductStore.load(dir);
    assert.ok(IAPProductStore.getProduct("old_pack"));

    writeProducts(dir, [{ productId: "gems_80", label: "80", rewards: [{ type: "currency", id: "DM", amount: 80 }] }]);
    IAPProductStore.load(dir);
    assert.strictEqual(IAPProductStore.getProduct("old_pack"), null);
    assert.strictEqual(IAPProductStore.getAllProducts().length, 1);
  });

  it("drops invalid rewards and products without rewards", () => {
    IAPProductStore.set({
      products: [
        {
          productId: "bundle",
          rewards: [
            { type: "Currency", id: "GO", amount: 100 },
            { type: "lootbox", id: "chest_epic_1", amount: 2 },
            { type: "gems", id: "DM", amount: 1 },
            { type: "unit_copies", id: "unit_knight", amount: 0 },
          ],
        },
        { productId: "empty", rewards: [] },
        { productId: "", rewards: [{ type: "currency", id: "DM", amount: 1 }] },
      ],
    });
    const bundle = IAPProductStore.getProduct("bundle");
    assert.ok(bundle);
    assert.deepStrictEqual(bundle!.rewards, [
      { type: "currency", id: "GO", amount: 100 },
      { type: "lootbox", id: "chest_epic_1", amount: 2 },
    ]);
    assert.strictEqual(bundle!.label, "bundle");
    assert.strictEqual(IAPProductStore.getProduct("empty"), null);
  });

  it("a broken file keeps the previous products", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-iap-"));
    writeProducts(dir, [{ productId: "gems_80", rewards: [{ type: "currency", id: "DM", amount: 80 }] }]);
    IAPProductStore.load(dir);
    fs.writeFileSync(path.join(dir, "iap_products.json"), "{ not json", "utf-8");
    IAPProductStore.load(dir);
    assert.ok(IAPProductStore.getProduct("gems_80"));
  });
});
