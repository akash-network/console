/** Amounts are 18-decimal atomics, as the escrow math in `@src/akash/dec` holds them. */
export interface EscrowAccount {
  owner: string;
  dseq: string;
  funds: bigint;
}

export interface EscrowPayment {
  owner: string;
  dseq: string;
  gseq: number;
  oseq: number;
  bseq: number;
  provider: string;
  withdrawn: bigint;
  balance: bigint;
}

export interface EscrowState {
  accounts: EscrowAccount[];
  payments: EscrowPayment[];
}

export type EscrowDifference =
  | { kind: "deployment_open_only_on_chain" | "deployment_open_only_in_index"; owner: string; dseq: string }
  | { kind: "funds_differ"; owner: string; dseq: string; chain: bigint; index: bigint }
  | ({ kind: "lease_open_only_on_chain" | "lease_open_only_in_index" } & LeaseId)
  | ({ kind: "payment_differs"; chain: PaymentAmounts; index: PaymentAmounts } & LeaseId);

type LeaseId = Pick<EscrowPayment, "owner" | "dseq" | "gseq" | "oseq" | "bseq" | "provider">;
type PaymentAmounts = Pick<EscrowPayment, "withdrawn" | "balance">;

/** Lists where the open deployments and leases of the index and of the chain, read at one height, do not agree. */
export function diffEscrow(chain: EscrowState, index: EscrowState): EscrowDifference[] {
  return [...diffAccounts(chain.accounts, index.accounts), ...diffPayments(chain.payments, index.payments)];
}

function diffAccounts(chain: EscrowAccount[], index: EscrowAccount[]): EscrowDifference[] {
  const differences: EscrowDifference[] = [];
  const indexed = new Map(index.map(account => [deploymentKey(account), account]));

  for (const account of chain) {
    const key = deploymentKey(account);
    const match = indexed.get(key);
    indexed.delete(key);
    if (!match) {
      differences.push({ kind: "deployment_open_only_on_chain", owner: account.owner, dseq: account.dseq });
    } else if (match.funds !== account.funds) {
      differences.push({ kind: "funds_differ", owner: account.owner, dseq: account.dseq, chain: account.funds, index: match.funds });
    }
  }
  for (const account of indexed.values()) {
    differences.push({ kind: "deployment_open_only_in_index", owner: account.owner, dseq: account.dseq });
  }

  return differences;
}

function diffPayments(chain: EscrowPayment[], index: EscrowPayment[]): EscrowDifference[] {
  const differences: EscrowDifference[] = [];
  const indexed = new Map(index.map(payment => [leaseKey(payment), payment]));

  for (const payment of chain) {
    const key = leaseKey(payment);
    const match = indexed.get(key);
    indexed.delete(key);
    if (!match) {
      differences.push({ kind: "lease_open_only_on_chain", ...leaseIdOf(payment) });
    } else if (match.withdrawn !== payment.withdrawn || match.balance !== payment.balance) {
      differences.push({ kind: "payment_differs", ...leaseIdOf(payment), chain: amountsOf(payment), index: amountsOf(match) });
    }
  }
  for (const payment of indexed.values()) {
    differences.push({ kind: "lease_open_only_in_index", ...leaseIdOf(payment) });
  }

  return differences;
}

export function deploymentKey({ owner, dseq }: { owner: string; dseq: string }): string {
  return `${owner}/${dseq}`;
}

function leaseKey(lease: LeaseId): string {
  return `${deploymentKey(lease)}/${lease.gseq}/${lease.oseq}/${lease.bseq}/${lease.provider}`;
}

function leaseIdOf({ owner, dseq, gseq, oseq, bseq, provider }: LeaseId): LeaseId {
  return { owner, dseq, gseq, oseq, bseq, provider };
}

function amountsOf({ withdrawn, balance }: PaymentAmounts): PaymentAmounts {
  return { withdrawn, balance };
}
