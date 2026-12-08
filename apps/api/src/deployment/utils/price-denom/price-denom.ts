import type { SDLInput } from "@akashnetwork/chain-sdk";

import { USDC_IBC_DENOMS } from "@src/billing/config/network.config";

type SdlPlacement = SDLInput["profiles"]["placement"];
type PriceCoin = SdlPlacement[string]["pricing"][string];

export type GrantDenom = PriceCoin["denom"];
export type PriceRestatement = { ok: true } | { ok: false; aktToUsdRate: number };

const AKT_DENOM = "uakt";
const ACT_DENOM = "uact";
const USDC_DENOMS: ReadonlySet<string> = new Set(["uusdc", ...Object.values(USDC_IBC_DENOMS)]);

/** BME moved every deployment priced in USDC to uact at the same amount, both being pegged to the dollar. */
export function restateUsdcPricesInUact(placement: SdlPlacement | undefined): boolean {
  const usdcPrices = findPrices(placement).filter(price => USDC_DENOMS.has(price.denom));

  for (const price of usdcPrices) {
    price.denom = ACT_DENOM;
  }

  return usdcPrices.length > 0;
}

/** Managed deployments pay out of a grant in a single denom, so a uakt ceiling is restated in it through the AKT price rather than swapped over. */
export async function restatePricesInGrantDenom(
  placement: SdlPlacement | undefined,
  options: { grantDenom: GrantDenom; loadAktToUsdRate: () => Promise<number> }
): Promise<PriceRestatement> {
  if (options.grantDenom === AKT_DENOM) return { ok: true };

  const aktPrices = new Set(findPrices(placement).filter(price => price.denom === AKT_DENOM));

  if (aktPrices.size === 0) return { ok: true };

  const aktToUsdRate = await options.loadAktToUsdRate();

  if (!Number.isFinite(aktToUsdRate) || aktToUsdRate <= 0) return { ok: false, aktToUsdRate };

  for (const price of aktPrices) {
    price.amount = convertedAmount(price.amount, aktToUsdRate);
    price.denom = options.grantDenom;
  }

  return { ok: true };
}

/** Rounds up so a converted ceiling never lands under the one the user stated. */
function convertedAmount(amount: PriceCoin["amount"], aktToUsdRate: number): PriceCoin["amount"] {
  const parsedAmount = Number(amount);

  if (!Number.isFinite(parsedAmount)) return amount;

  return Math.ceil(parsedAmount * aktToUsdRate);
}

/** A YAML alias resolves to the one price object it points at, so the walk can return it once per service that references it. */
function findPrices(placement: SdlPlacement | undefined): PriceCoin[] {
  if (!placement || typeof placement !== "object") return [];

  return Object.values(placement).flatMap(profile => {
    if (!profile || typeof profile !== "object" || !profile.pricing || typeof profile.pricing !== "object") return [];

    return Object.values(profile.pricing).filter((price): price is PriceCoin => !!price && typeof price === "object");
  });
}
