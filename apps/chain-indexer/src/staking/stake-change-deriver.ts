import type { stakeChangeType } from "@src/db/schema";
import { operatorToAccountAddress } from "@src/genesis/genesis-address";
import type { DecodedBlock } from "@src/pipeline/decoded-block";
import type { ExecutedMessage } from "@src/pipeline/msg-exec";
import { toExecutedMessageSlots } from "@src/pipeline/msg-exec";

export interface StakeChange {
  ordinal: number;
  txIndex: number;
  type: (typeof stakeChangeType.enumValues)[number];
  delegator: string;
  /** Account address of the validator's operator. */
  validator: string;
  otherValidator: string | null;
  amount: string;
}

export interface StakeChangeBlockChanges {
  height: number;
  changes: StakeChange[];
}

type Movement = Omit<StakeChange, "ordinal" | "txIndex">;
type MessageBody = Record<string, unknown>;

const AMOUNT_PATTERN = /^\d{1,38}$/;

const MOVEMENTS_BY_MESSAGE_TYPE: Record<string, (body: MessageBody) => Movement[]> = {
  "/cosmos.staking.v1beta1.MsgDelegate": body => moveAt("delegate", body),
  "/cosmos.staking.v1beta1.MsgUndelegate": body => moveAt("undelegate", body),
  "/cosmos.staking.v1beta1.MsgCancelUnbondingDelegation": body => moveAt("cancel_undelegation", body),
  "/cosmos.staking.v1beta1.MsgBeginRedelegate": redelegate,
  "/cosmos.staking.v1beta1.MsgCreateValidator": delegateToOwnValidator
};

/** A redelegation is the only message that moves stake at two validators. */
const MAX_MOVEMENTS_PER_MESSAGE = 2;

/**
 * Reads the messages rather than the events, because the events of older chain versions don't name the delegator. A movement is numbered by its message's place
 * in the block, whatever the messages around it are, so a later version that reads more of them gives the stored ones the same ordinals.
 */
export function deriveStakeChanges(block: DecodedBlock): StakeChangeBlockChanges {
  const executed = block.transactions
    .filter(({ code }) => code === 0)
    .flatMap(tx => tx.messages.flatMap(message => toExecutedMessageSlots(message)).map(message => ({ txIndex: tx.index, message })));

  return {
    height: block.height,
    changes: executed.flatMap(({ txIndex, message }, place) =>
      movementsOf(message).map((movement, index) => ({ ...movement, txIndex, ordinal: place * MAX_MOVEMENTS_PER_MESSAGE + index }))
    )
  };
}

function movementsOf(message: ExecutedMessage | null): Movement[] {
  return (message && MOVEMENTS_BY_MESSAGE_TYPE[message.typeUrl]?.((message.body ?? {}) as MessageBody)) ?? [];
}

export function collectStakeChangeAddresses(blocks: StakeChangeBlockChanges[]): Set<string> {
  return new Set(
    blocks.flatMap(({ changes }) =>
      changes.flatMap(({ delegator, validator, otherValidator }) => [delegator, validator, ...(otherValidator ? [otherValidator] : [])])
    )
  );
}

function moveAt(type: "delegate" | "undelegate" | "cancel_undelegation", body: MessageBody): Movement[] {
  const delegator = body.delegatorAddress as string | undefined;
  const validator = asOperatorAccount(body.validatorAddress);
  const amount = asAmount(body.amount);

  return delegator && validator && amount ? [{ type, delegator, validator, otherValidator: null, amount }] : [];
}

function redelegate(body: MessageBody): Movement[] {
  const delegator = body.delegatorAddress as string | undefined;
  const source = asOperatorAccount(body.validatorSrcAddress);
  const destination = asOperatorAccount(body.validatorDstAddress);
  const amount = asAmount(body.amount);
  if (!delegator || !source || !destination || !amount) {
    return [];
  }

  return [
    { type: "redelegate_out", delegator, validator: source, otherValidator: destination, amount },
    { type: "redelegate_in", delegator, validator: destination, otherValidator: source, amount }
  ];
}

function delegateToOwnValidator(body: MessageBody): Movement[] {
  const operator = asOperatorAccount(body.validatorAddress);
  const amount = asAmount(body.value);

  return operator && amount ? [{ type: "delegate", delegator: operator, validator: operator, otherValidator: null, amount }] : [];
}

function asOperatorAccount(value: unknown): string | null {
  try {
    return operatorToAccountAddress(String(value));
  } catch {
    return null;
  }
}

/** Only the bond denom can be staked, so a successful message never carries another. */
function asAmount(coin: unknown): string | null {
  const amount = String((coin as { amount?: unknown } | undefined)?.amount);
  return AMOUNT_PATTERN.test(amount) ? amount : null;
}
