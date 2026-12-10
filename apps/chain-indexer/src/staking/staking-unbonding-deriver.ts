import type { stakingUnbondingType } from "@src/db/schema";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";

const UNBOND_EVENT_TYPE = "unbond";
const CANCEL_UNBONDING_EVENT_TYPE = "cancel_unbonding_delegation";

/** Every staking event the handler reads, for the decoder's event filter. */
export const STAKING_UNBONDING_EVENT_TYPES = [UNBOND_EVENT_TYPE, CANCEL_UNBONDING_EVENT_TYPE];

/** Only the bond denom can be unbonded, and early chain versions left the denom out; the amount column is numeric(38, 0). */
const UAKT_AMOUNT_PATTERN = /^(\d{1,38})(uakt)?$/;
const INTEGER_PATTERN = /^\d+$/;

export interface StakingUnbonding {
  ordinal: number;
  txIndex: number;
  type: (typeof stakingUnbondingType.enumValues)[number];
  delegator: string;
  validator: string;
  amount: string;
  completionTime: Date | null;
  creationHeight: number | null;
}

export interface StakingUnbondingBlockChanges {
  height: number;
  unbondings: StakingUnbonding[];
  warnings: string[];
}

/**
 * Reads the events of successful transactions rather than the messages, so unbondings sent through authz are counted.
 * `ordinal` counts every unbonding event in scan order, including the malformed ones, so a later parser fix replays with stable ordinals.
 */
export function deriveStakingUnbondings(block: DecodedBlock): StakingUnbondingBlockChanges {
  const unbondings: StakingUnbonding[] = [];
  const warnings: string[] = [];
  let ordinal = 0;

  for (const tx of block.transactions) {
    if (tx.code !== 0) {
      continue;
    }
    for (const event of tx.events) {
      if (event.type !== UNBOND_EVENT_TYPE && event.type !== CANCEL_UNBONDING_EVENT_TYPE) {
        continue;
      }
      const unbonding = event.type === UNBOND_EVENT_TYPE ? parseUnbond(event) : parseCancellation(event);
      if (unbonding) {
        unbondings.push({ ...unbonding, ordinal, txIndex: tx.index });
      } else {
        warnings.push(`height=${block.height} ordinal=${ordinal} type=${event.type}: malformed unbonding event`);
      }
      ordinal += 1;
    }
  }

  return { height: block.height, unbondings, warnings };
}

export function collectStakingUnbondingAddresses(blocks: StakingUnbondingBlockChanges[]): Set<string> {
  return new Set(blocks.flatMap(block => block.unbondings.map(unbonding => unbonding.delegator)));
}

type ParsedUnbonding = Omit<StakingUnbonding, "ordinal" | "txIndex">;

function parseUnbond(event: DecodedEvent): ParsedUnbonding | null {
  const common = parseCommon(event);
  const completionTime = parseDate(event.attributes.completion_time);
  if (!common || !completionTime) {
    return null;
  }
  return { ...common, type: "unbond", completionTime, creationHeight: null };
}

function parseCancellation(event: DecodedEvent): ParsedUnbonding | null {
  const common = parseCommon(event);
  const creationHeight = parseHeight(event.attributes.creation_height);
  if (!common || creationHeight === null) {
    return null;
  }
  return { ...common, type: "cancel", completionTime: null, creationHeight };
}

function parseCommon(event: DecodedEvent): Pick<StakingUnbonding, "delegator" | "validator" | "amount"> | null {
  const { delegator, validator } = event.attributes;
  const amount = UAKT_AMOUNT_PATTERN.exec(event.attributes.amount ?? "")?.[1];
  if (!delegator || !validator || !amount) {
    return null;
  }
  return { delegator, validator, amount };
}

function parseDate(value: string | undefined): Date | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseHeight(value: string | undefined): number | null {
  if (!value || !INTEGER_PATTERN.test(value)) {
    return null;
  }
  const height = Number(value);
  return Number.isSafeInteger(height) ? height : null;
}
