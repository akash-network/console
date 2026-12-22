import { consensusHexAddress, ED25519_PUBKEY_TYPE } from "@src/genesis/genesis-address";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import type { RpcValidatorUpdate } from "@src/rpc/rpc-types";

export interface ValidatorPower {
  hexAddress: string;
  /** Whole tokens; zero once the validator left the active set. */
  power: number;
}

export interface ValidatorPowerDay extends ValidatorPower {
  day: string;
  height: number;
}

export function parseValidatorPowers(updates: RpcValidatorUpdate[] | null | undefined): ValidatorPower[] {
  return (updates ?? []).map(({ pub_key, power }) => ({
    hexAddress: consensusHexAddress(ED25519_PUBKEY_TYPE, pub_key.Sum.value.ed25519),
    power: Number(power ?? 0)
  }));
}

/** The power each validator ended a day with, for the days on which it changed. */
export function deriveValidatorPowerDays(blocks: Array<Pick<DecodedBlock, "height" | "datetime" | "validatorPowers">>): ValidatorPowerDay[] {
  const latest = new Map<string, ValidatorPowerDay>();

  for (const { height, datetime, validatorPowers } of blocks) {
    const day = toUtcDay(datetime);
    for (const { hexAddress, power } of validatorPowers) {
      latest.set(`${day}/${hexAddress}`, { hexAddress, day, power, height });
    }
  }

  return [...latest.values()];
}

export function toUtcDay(time: Date): string {
  return time.toISOString().slice(0, 10);
}
