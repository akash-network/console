import type { FeeCoin } from "@src/db/schema";

const UAKT_DENOM = "uakt";

/** The two fields of a message body that can carry its amount, so a list query reads those instead of the whole body. */
export interface MessageAmountFields {
  amount: unknown;
  deposit: unknown;
}

type AmountReader = (fields: MessageAmountFields) => FeeCoin | null;

const readUaktAmongCoins: AmountReader = fields => coinsOf(fields.amount).find(coin => coin.denom === UAKT_DENOM) ?? null;

const readUaktCoin: AmountReader = fields => {
  const coin = coinOf(fields.amount);
  return coin?.denom === UAKT_DENOM ? coin : null;
};

const readDepositedCoin: AmountReader = fields => coinOf(fields.amount);

const readEscrowDepositedCoin: AmountReader = fields => (isRecord(fields.deposit) ? coinOf(fields.deposit.amount) : null);

const TRANSFER_AMOUNT_READERS: Readonly<Record<string, AmountReader>> = {
  "/cosmos.bank.v1beta1.MsgSend": readUaktAmongCoins,
  "/cosmos.distribution.v1beta1.MsgFundCommunityPool": readUaktAmongCoins,
  "/cosmos.gov.v1beta1.MsgDeposit": readUaktAmongCoins,
  "/cosmos.staking.v1beta1.MsgBeginRedelegate": readUaktCoin,
  "/cosmos.staking.v1beta1.MsgDelegate": readUaktCoin,
  "/cosmos.staking.v1beta1.MsgUndelegate": readUaktCoin
};

const DEPLOYMENT_DEPOSIT_AMOUNT_READERS: Readonly<Record<string, AmountReader>> = {
  "/akash.deployment.v1beta1.MsgDepositDeployment": readDepositedCoin,
  "/akash.deployment.v1beta2.MsgDepositDeployment": readDepositedCoin,
  "/akash.deployment.v1beta3.MsgDepositDeployment": readDepositedCoin,
  "/akash.escrow.v1.MsgAccountDeposit": readEscrowDepositedCoin
};

/**
 * The amount the legacy indexer stored on a message: the uakt of a transfer, delegation or governance deposit whether or not the
 * transaction succeeded, and the coin of a deployment deposit in any denom only when it did.
 */
export function deriveMessageAmount(type: string, fields: MessageAmountFields, transactionSucceeded: boolean): FeeCoin | null {
  const reader = TRANSFER_AMOUNT_READERS[type] ?? (transactionSucceeded ? DEPLOYMENT_DEPOSIT_AMOUNT_READERS[type] : undefined);
  return reader ? reader(fields) : null;
}

function coinsOf(value: unknown): FeeCoin[] {
  return Array.isArray(value) ? value.flatMap(entry => coinOf(entry) ?? []) : [];
}

function coinOf(value: unknown): FeeCoin | null {
  return isRecord(value) && typeof value.denom === "string" && typeof value.amount === "string" ? { denom: value.denom, amount: value.amount } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
