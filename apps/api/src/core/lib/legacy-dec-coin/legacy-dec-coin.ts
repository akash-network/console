import { Coin, DecCoin } from "@akashnetwork/akash-api/cosmos/base/v1beta1";

const LEGACY_DEC_PRECISION = 18;
const LEGACY_DEC_SCALE = 10n ** BigInt(LEGACY_DEC_PRECISION);

export function legacyDecFromAtomics(atomics: string): string {
  if (!atomics) return "";

  const value = BigInt(atomics);
  const sign = value < 0n ? "-" : "";
  const magnitude = value < 0n ? -value : value;
  const whole = magnitude / LEGACY_DEC_SCALE;
  const fraction = (magnitude % LEGACY_DEC_SCALE).toString().padStart(LEGACY_DEC_PRECISION, "0").replace(/0+$/, "");

  return fraction ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

export function legacyDecToAtomics(decimal: string): string {
  if (!decimal) return "";

  const [whole, fraction = ""] = decimal.split(".");

  if (fraction.length > LEGACY_DEC_PRECISION) {
    throw new Error(`DecCoin amount ${decimal} has more than ${LEGACY_DEC_PRECISION} decimal places`);
  }

  return BigInt(whole + fraction.padEnd(LEGACY_DEC_PRECISION, "0")).toString();
}

/** akash-api decodes DecCoin amounts through a float and `toPrecision(18)`, which rounds them and can print them in exponent form. */
export function installExactLegacyDecCoinCodec(): void {
  DecCoin.decode = (input, length) => {
    const { denom, amount } = Coin.decode(input, length);
    return { $type: DecCoin.$type, denom, amount: legacyDecFromAtomics(amount) };
  };
  DecCoin.encode = (message, writer) => Coin.encode({ $type: Coin.$type, denom: message.denom, amount: legacyDecToAtomics(message.amount) }, writer);
}
