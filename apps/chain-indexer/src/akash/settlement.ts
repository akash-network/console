import { decFromInt, decMul, decMulInt, decQuo, decTruncateInt, minBigInt } from "@src/akash/dec";

export interface EscrowRules {
  /** The akash-node v1.0.0 upgrade height, from which the keeper pays a short balance out in payment order and a lease creation no longer credits the leases it settles. */
  paymentOrderSettlementHeight: number;
  /** The akash-node v1.1.0 upgrade height, from which the keeper owes each lease whole units at every settlement. */
  wholeUnitSettlementHeight: number;
  /** The akash-node v2.2.0 upgrade height, from which a withdrawal or a deployment close pays out again when the deployment was already settled in that block. */
  sameBlockPayoutHeight: number;
  /** The height at which mainnet's akash-node v1.1.0 upgrade closed every open axlUSDC deployment without settling it; no other network held one. */
  usdcForcedCloseHeight: number | null;
}

export interface SettlementDeployment {
  /** Escrow funds in Dec atomics (10^-18 of the u-denom unit). */
  balance: bigint;
  lastWithdrawHeight: number | null;
  closedHeight: number | null;
}

export interface SettlementLease {
  /** Per-block rate in Dec atomics; fractional since v1beta3 bids price in DecCoin. */
  price: bigint;
  /** Accrued-but-unwithdrawn earnings (the on-chain payment balance); payouts truncate from here. */
  balance: bigint;
  /** What an overdraw left owed to the lease (the on-chain payment's unsettled amount), in Dec atomics. */
  unsettled: bigint;
  closedHeight: number | null;
}

export interface SettlementResult {
  /** Sum of the open leases' per-block rates before any overdraw close, in Dec atomics. */
  blockRate: bigint;
  overdrawn: boolean;
}

/** Escrow accounts settle to at most 1 u-denom unit of rounding dust on an overdraw close. */
const MAX_SETTLEMENT_DUST = 10n ** 18n;

/** The block rate is the sum of the open leases' per-block prices; callers pass the leases they consider open. */
export function sumLeaseRate<T extends { price: bigint }>(leases: T[]): bigint {
  return leases.reduce((sum, lease) => sum + lease.price, 0n);
}

/** Port of akash-node x/escrow accountSettle on exact LegacyDec math; mutates the passed states, and expects the open leases in escrow payment order. */
export function settle(deployment: SettlementDeployment, openLeases: SettlementLease[], height: number, rules: EscrowRules): SettlementResult {
  const blockRate = sumLeaseRate(openLeases);

  if (height === deployment.lastWithdrawHeight) return { blockRate, overdrawn: false };

  const heightDelta = BigInt(height - (deployment.lastWithdrawHeight ?? 0));
  deployment.lastWithdrawHeight = height;

  if (openLeases.length === 0) return { blockRate: 0n, overdrawn: false };

  if (blockRate <= 0n) return { blockRate, overdrawn: false };

  const overdrawn =
    height >= rules.paymentOrderSettlementHeight
      ? accrueInPaymentOrder(deployment, openLeases, heightDelta, height >= rules.wholeUnitSettlementHeight)
      : accrueFullBlocksThenByRateWeight(deployment, openLeases, blockRate, heightDelta, height);

  if (overdrawn) {
    deployment.closedHeight = height;
    for (const lease of openLeases) {
      lease.closedHeight ??= height;
    }
  }

  return { blockRate, overdrawn };
}

/** From akash-node v1.0.0 the keeper's PaymentCreate settles the account and saves only the account, so the open leases never receive what that settlement took from the deployment. */
export function settleOnLeaseCreation(deployment: SettlementDeployment, openLeases: SettlementLease[], height: number, rules: EscrowRules): SettlementResult {
  const leaseBalancesBefore = openLeases.map(lease => lease.balance);
  const result = settle(deployment, openLeases, height, rules);

  if (height >= rules.paymentOrderSettlementHeight && !result.overdrawn) {
    openLeases.forEach((lease, index) => {
      lease.balance = leaseBalancesBefore[index];
    });
  }

  return result;
}

/** The v1.0.0 keeper zeroes the unsettled amount it computes, so a shortfall is only remembered once settlement is in whole units. */
function accrueInPaymentOrder(deployment: SettlementDeployment, openLeases: SettlementLease[], heightDelta: bigint, inWholeUnits: boolean): boolean {
  let overdrawn = false;

  for (const lease of openLeases) {
    const exactlyOwed = decMulInt(lease.price, heightDelta);
    const owed = inWholeUnits ? decFromInt(decTruncateInt(exactlyOwed)) : exactlyOwed;
    const paid = minBigInt(owed, deployment.balance);
    lease.balance += paid;
    deployment.balance -= paid;

    if (paid < owed) {
      overdrawn = true;
      lease.unsettled += inWholeUnits ? owed - paid : 0n;
    }
  }

  return overdrawn;
}

function accrueFullBlocksThenByRateWeight(
  deployment: SettlementDeployment,
  openLeases: SettlementLease[],
  blockRate: bigint,
  heightDelta: bigint,
  height: number
): boolean {
  const numFullBlocks = minBigInt(decTruncateInt(decQuo(deployment.balance, blockRate)), heightDelta);

  for (const lease of openLeases) {
    lease.balance += decMulInt(lease.price, numFullBlocks);
  }
  deployment.balance -= decMulInt(blockRate, numFullBlocks);

  if (numFullBlocks === heightDelta) return false;

  distributeWeighted(deployment, openLeases, blockRate, height);
  return true;
}

function distributeWeighted(deployment: SettlementDeployment, openLeases: SettlementLease[], blockRate: bigint, height: number): void {
  const remaining = deployment.balance;
  let transferred = 0n;

  for (const lease of openLeases) {
    const amount = decQuo(decMul(remaining, lease.price), blockRate);
    lease.balance += amount;
    transferred += amount;
  }

  deployment.balance -= transferred;

  const dust = deployment.balance < 0n ? -deployment.balance : deployment.balance;
  if (dust > MAX_SETTLEMENT_DUST) {
    throw new Error(`Invalid settlement at height ${height}: ${deployment.balance} atomics remain after weighted distribution`);
  }
}
