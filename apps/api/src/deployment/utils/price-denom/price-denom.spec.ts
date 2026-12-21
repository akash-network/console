import type { SDLInput } from "@akashnetwork/chain-sdk";
import { describe, expect, it, vi } from "bun:test";

import { restatePricesInGrantDenom, restateUsdcPricesInUact } from "./price-denom";

const MAINNET_USDC_IBC_DENOM = "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1";
const SANDBOX_USDC_IBC_DENOM = "ibc/028CD1864059EEFB48A6048376165318E3E82C234390AE5A6D7B22001725B06E";

describe("restatePricesInGrantDenom", () => {
  it("converts a uakt ceiling into the grant denom at the akt price", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 55 } });

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.325 });

    expect(result).toEqual({ ok: true });
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 18 });
  });

  it("rounds a converted ceiling up so it never lands under the price the user asked for", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 3 } });

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 1.1 });

    expect(placement.westcoast.pricing.web.amount).toBe(4);
  });

  it("converts a ceiling stated as a string", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: "1000" } });

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.5 });

    expect(placement.westcoast.pricing.web.amount).toBe(500);
  });

  it("converts a price node shared by two services exactly once", async () => {
    const shared = { denom: "uakt", amount: 55 };
    const placement = { westcoast: { pricing: { web: shared, api: shared } } } as unknown as SDLInput["profiles"]["placement"];

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.325 });

    expect(shared).toEqual({ denom: "uact", amount: 18 });
  });

  it("converts every uakt ceiling from a single rate lookup", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 100 }, api: { denom: "uakt", amount: 200 } });
    const loadAktToUsdRate = vi.fn().mockResolvedValue(0.5);

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate });

    expect(placement.westcoast.pricing.web.amount).toBe(50);
    expect(placement.westcoast.pricing.api.amount).toBe(100);
    expect(loadAktToUsdRate).toHaveBeenCalledTimes(1);
  });

  it("leaves every price alone when the grant already pays in uakt", async () => {
    const placement = placementWith({ web: { denom: "uact", amount: 50 } });
    const loadAktToUsdRate = vi.fn();

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uakt", loadAktToUsdRate });

    expect(result).toEqual({ ok: true });
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 50 });
    expect(loadAktToUsdRate).not.toHaveBeenCalled();
  });

  it("leaves a usdc price for sdl validation to reject", async () => {
    const placement = placementWith({ web: { denom: "uusdc", amount: 26 } });
    const loadAktToUsdRate = vi.fn();

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate });

    expect(result).toEqual({ ok: true });
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uusdc", amount: 26 });
    expect(loadAktToUsdRate).not.toHaveBeenCalled();
  });

  it("leaves the legacy ibc usdc denom for sdl validation to reject", async () => {
    const placement = placementWith({ web: { denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: 26 } });
    const loadAktToUsdRate = vi.fn();

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate });

    expect(placement.westcoast.pricing.web).toEqual({ denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: 26 });
    expect(loadAktToUsdRate).not.toHaveBeenCalled();
  });

  it("leaves a denom the grant cannot restate for sdl validation to reject", async () => {
    const placement = placementWith({ web: { denom: "uatom", amount: 100 } });
    const loadAktToUsdRate = vi.fn();

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate });

    expect(result).toEqual({ ok: true });
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uatom", amount: 100 });
    expect(loadAktToUsdRate).not.toHaveBeenCalled();
  });

  it("converts a uakt ceiling even when another service prices in a denom it cannot restate", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 100 }, api: { denom: "uatom", amount: 100 } });

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.5 });

    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 50 });
    expect(placement.westcoast.pricing.api).toEqual({ denom: "uatom", amount: 100 });
  });

  it("leaves a price already in the grant denom alone", async () => {
    const placement = placementWith({ web: { denom: "uact", amount: 100000 } });
    const loadAktToUsdRate = vi.fn();

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate });

    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 100000 });
    expect(loadAktToUsdRate).not.toHaveBeenCalled();
  });

  it("reports the unusable rate and leaves the price untouched when the akt price is unavailable", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 55 } });

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0 });

    expect(result).toEqual({ ok: false, aktToUsdRate: 0 });
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uakt", amount: 55 });
  });

  it("reports failure when the akt price is not a finite number", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: 55 } });

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => NaN });

    expect(result).toMatchObject({ ok: false });
  });

  it("leaves an amount that is not a number to downstream validation", async () => {
    const placement = placementWith({ web: { denom: "uakt", amount: "not-a-number" } });

    await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.5 });

    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: "not-a-number" });
  });

  it("tolerates a placement without pricing", async () => {
    const placement = { westcoast: {} } as unknown as SDLInput["profiles"]["placement"];

    const result = await restatePricesInGrantDenom(placement, { grantDenom: "uact", loadAktToUsdRate: async () => 0.5 });

    expect(result).toEqual({ ok: true });
  });

  it("tolerates a missing placement", async () => {
    const result = await restatePricesInGrantDenom(undefined, { grantDenom: "uact", loadAktToUsdRate: async () => 0.5 });

    expect(result).toEqual({ ok: true });
  });
});

describe("restateUsdcPricesInUact", () => {
  it.each(["uusdc", MAINNET_USDC_IBC_DENOM, SANDBOX_USDC_IBC_DENOM])("restates a %s price in uact at the same amount", denom => {
    const placement = placementWith({ web: { denom, amount: 26 } });

    const isRestated = restateUsdcPricesInUact(placement);

    expect(isRestated).toBe(true);
    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 26 });
  });

  it("restates every usdc price and leaves the others as they are", () => {
    const placement = placementWith({ web: { denom: MAINNET_USDC_IBC_DENOM, amount: 26 }, api: { denom: "uakt", amount: 100 } });

    restateUsdcPricesInUact(placement);

    expect(placement.westcoast.pricing.web).toEqual({ denom: "uact", amount: 26 });
    expect(placement.westcoast.pricing.api).toEqual({ denom: "uakt", amount: 100 });
  });

  it.each(["uact", "uakt", "uatom"])("reports nothing restated for a placement priced only in %s", denom => {
    const placement = placementWith({ web: { denom, amount: 100 } });

    const isRestated = restateUsdcPricesInUact(placement);

    expect(isRestated).toBe(false);
    expect(placement.westcoast.pricing.web).toEqual({ denom, amount: 100 });
  });

  it("reports nothing restated for a missing placement", () => {
    expect(restateUsdcPricesInUact(undefined)).toBe(false);
  });
});

function placementWith(pricing: Record<string, { denom: string; amount: string | number }>) {
  return { westcoast: { pricing } } as unknown as SDLInput["profiles"]["placement"];
}
