interface Coin {
  denom: string;
  amount: string;
}

interface ChainIndexerMessage {
  index: number;
  type: string;
  amount: Coin | null;
}

export interface LegacyTransactionMessage {
  id: string;
  type: string;
  amount: number;
}

/** The legacy column held the uakt fee only, so other denoms are left out to keep the numbers comparable. */
export function sumUaktFee(fee: Coin[]): number {
  return fee.filter(coin => coin.denom === "uakt").reduce((sum, coin) => sum + Math.floor(Number(coin.amount)), 0);
}

/** Legacy message ids were database keys nothing else refers to, so the transaction hash and the message's position stand in. */
export function toLegacyMessageId(transactionHash: string, messageIndex: number): string {
  return `${transactionHash}-${messageIndex}`;
}

export function toLegacyMessage(transactionHash: string, message: ChainIndexerMessage): LegacyTransactionMessage {
  return {
    id: toLegacyMessageId(transactionHash, message.index),
    type: message.type,
    amount: message.amount ? Math.floor(Number(message.amount.amount)) : 0
  };
}

/** The legacy API reported the chain's log only for a failed transaction. */
export function toLegacyError(transaction: { code: number; error: string | null }): string | null {
  return transaction.code === 0 ? null : transaction.error;
}
