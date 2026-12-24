import type { AkashBlockChanges, AkashChange, DeploymentKey, LeaseSlot, NormalizedGroup, NormalizedResource } from "@src/akash/akash-changes";
import { isProviderChange } from "@src/akash/akash-changes";
import { DEC_ONE, decCeilInt, decFromInt, decFromString, decMulInt, decQuo, decToString, decTruncateInt, minBigInt } from "@src/akash/dec";
import { normalizeDenom } from "@src/akash/denom";
import type { EscrowRules } from "@src/akash/settlement";
import { settle, settleOnLeaseCreation, sumLeaseRate } from "@src/akash/settlement";
import type { bidState, deploymentCloseReason, deploymentEventType, groupState } from "@src/db/schema";

export type DeploymentCloseReason = (typeof deploymentCloseReason.enumValues)[number];
export type DeploymentEventType = (typeof deploymentEventType.enumValues)[number];
export type GroupStateValue = (typeof groupState.enumValues)[number];
export type BidStateValue = (typeof bidState.enumValues)[number];

export interface ResourceTotals {
  cpuUnits: number;
  gpuUnits: number;
  memoryBytes: number;
  ephemeralStorageBytes: number;
  persistentStorageBytes: number;
}

export interface GroupAggState {
  gseq: number;
  state: GroupStateValue;
  closedHeight: number | null;
  resources: NormalizedResource[];
}

export interface BidAggState {
  gseq: number;
  oseq: number;
  bseq: number;
  provider: string;
  price: bigint;
  denom: string;
  state: BidStateValue;
  createdHeight: number;
  closedHeight: number | null;
  /** The settlement closed this bid at an overdraw and the chain has not confirmed the close yet, so a later chain close event moves it. */
  closedBySettlement: boolean;
}

export interface LeaseAggState extends ResourceTotals {
  gseq: number;
  oseq: number;
  bseq: number;
  provider: string;
  price: bigint;
  denom: string;
  /** Accrued-but-unwithdrawn earnings, mirroring the on-chain payment balance. */
  balance: bigint;
  /** Paid-out total; the chain truncates every payout to whole units, so this is always integral. */
  withdrawn: bigint;
  /** What an overdraw left owed to the lease, mirroring the on-chain payment's unsettled amount. */
  unsettled: bigint;
  /** The keeper closed this lease without closing its payment (before akash-node v1.1.0 when the close overdrew, until v2.2.0 in a block that had already settled the deployment), so it kept accruing until the deployment closed; an overdraw leaves it set, as the payment turns overdrawn rather than closed. */
  paymentLeftOpen: boolean;
  predictedClosedHeight: bigint;
  createdHeight: number;
  createdAt: Date;
  closedHeight: number | null;
  closedAt: Date | null;
  /** The settlement closed this lease at an overdraw and the chain has not confirmed the close yet, so a later chain close event moves it. */
  closedBySettlement: boolean;
}

export interface DeploymentEventDraft {
  height: number;
  ordinal: number;
  txIndex: number | null;
  msgIndex: number | null;
  type: DeploymentEventType;
  details: Record<string, unknown> | null;
}

export interface DeploymentAggState extends ResourceTotals {
  key: DeploymentKey;
  denom: string;
  deposit: bigint;
  balance: bigint;
  withdrawn: bigint;
  lastWithdrawHeight: number | null;
  lastProcessedHeight: number;
  createdHeight: number;
  createdAt: Date;
  closedHeight: number | null;
  closedAt: Date | null;
  closeReason: DeploymentCloseReason | null;
  groups: GroupAggState[];
  bids: BidAggState[];
  leases: LeaseAggState[];
  events: DeploymentEventDraft[];
  isNew: boolean;
  touched: boolean;
}

export interface ReducerWarning {
  code: "AKASH_ORPHAN_REFERENCE" | "AKASH_UNKNOWN_DENOM";
  kind: AkashChange["kind"];
  owner: string;
  dseq: string;
  height: number;
}

export function stateKey(key: DeploymentKey): string {
  return `${key.owner}/${key.dseq}`;
}

/**
 * Applies one block's derived changes to the in-memory deployment states, porting the legacy
 * indexer's handler semantics onto the current keeper's exact escrow math. Blocks must be applied in
 * ascending height order. A block at or below a deployment's `lastProcessedHeight` watermark is a
 * duplicate commit (replay or an overlapping writer) and is skipped for that deployment, which keeps
 * the read-modify-write escrow state idempotent; both runners commit strictly in order, so an
 * older-than-watermark block can never carry unseen changes.
 */
export function applyBlockChanges(states: Map<string, DeploymentAggState>, block: AkashBlockChanges, escrowRules: EscrowRules): ReducerWarning[] {
  const warnings: ReducerWarning[] = [];
  const decided = new Map<string, boolean>();

  for (const change of block.changes) {
    if (isProviderChange(change)) {
      continue;
    }
    const key = stateKey(change.key);

    if (change.kind === "deploymentCreated") {
      if (shouldApply(decided, states.get(key), block.height, key)) {
        createDeployment(states, change, block, warnings);
      }
      continue;
    }

    const state = states.get(key);
    if (!state) {
      warnings.push({ code: "AKASH_ORPHAN_REFERENCE", kind: change.kind, owner: change.key.owner, dseq: change.key.dseq, height: block.height });
      continue;
    }
    if (!shouldApply(decided, state, block.height, key)) {
      continue;
    }

    applyChange(state, change, block, escrowRules, warnings);
  }

  for (const [key, applied] of decided) {
    const state = states.get(key);
    if (state && applied) {
      state.lastProcessedHeight = block.height;
      state.touched = true;
    }
  }

  return warnings;
}

/** The skip decision is made once per deployment per block, so a deployment created earlier in the same block still receives its later changes. */
function shouldApply(decided: Map<string, boolean>, state: DeploymentAggState | undefined, height: number, key: string): boolean {
  const existing = decided.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const applies = !state || height > state.lastProcessedHeight;
  decided.set(key, applies);
  return applies;
}

function applyChange(state: DeploymentAggState, change: AkashChange, block: AkashBlockChanges, escrowRules: EscrowRules, warnings: ReducerWarning[]): void {
  closePaymentsLeftOpen(state, block.height, escrowRules);
  switch (change.kind) {
    case "deploymentDeposited":
      return applyDeposit(state, change, block);
    case "deploymentUpdated":
      return addEvent(state, block, change, "updated", null);
    case "deploymentClosed":
      return applyDeploymentClose(state, change, block, escrowRules, "close_message");
    case "deploymentClosedEvent":
      return applyDeploymentCloseEvent(state, change, block, escrowRules);
    case "groupClosed":
      return applyGroupChange(state, change, block, "closed", "group_closed");
    case "groupPaused":
      return applyGroupChange(state, change, block, "paused", "group_paused");
    case "groupStarted":
      return applyGroupChange(state, change, block, "open", "group_started");
    case "bidCreated":
      return applyBidCreated(state, change, block);
    case "bidClosed":
      return applyBidClosed(state, change, block, escrowRules);
    case "leaseCreated":
      return applyLeaseCreated(state, change, block, escrowRules, warnings);
    case "leaseClosed":
      return applyLeaseClosed(state, change, block, escrowRules);
    case "leaseWithdrawn":
      return applyLeaseWithdrawn(state, change, block, escrowRules, warnings);
    case "leaseClosedEvent":
      return applyLeaseClosedEvent(state, change, block, escrowRules);
  }
}

function createDeployment(
  states: Map<string, DeploymentAggState>,
  change: Extract<AkashChange, { kind: "deploymentCreated" }>,
  block: AkashBlockChanges,
  warnings: ReducerWarning[]
): void {
  const { denom, known } = normalizeDenom(change.denom);
  if (!known) {
    warnings.push({ code: "AKASH_UNKNOWN_DENOM", kind: change.kind, owner: change.key.owner, dseq: change.key.dseq, height: block.height });
  }

  const state: DeploymentAggState = {
    key: change.key,
    denom,
    deposit: BigInt(change.deposit),
    balance: decFromString(change.deposit),
    withdrawn: 0n,
    lastWithdrawHeight: null,
    lastProcessedHeight: 0,
    createdHeight: block.height,
    createdAt: block.datetime,
    closedHeight: null,
    closedAt: null,
    closeReason: null,
    ...sumGroupTotals(change.groups),
    groups: change.groups.map(group => ({ gseq: group.gseq, state: "open", closedHeight: null, resources: group.resources })),
    bids: [],
    leases: [],
    events: [],
    isNew: true,
    touched: true
  };

  states.set(stateKey(change.key), state);
  addEvent(state, block, change, "created", { deposit: change.deposit, denom, ...(change.depositor ? { depositor: change.depositor } : {}) });
}

function applyDeposit(state: DeploymentAggState, change: Extract<AkashChange, { kind: "deploymentDeposited" }>, block: AkashBlockChanges): void {
  const deposited = decFromString(change.amount);
  state.deposit += BigInt(change.amount);
  state.balance += deposited;
  payUnsettledLeases(state, deposited);

  const blockRate = sumLeaseRate(state.leases.filter(hasOpenPayment));
  for (const lease of state.leases.filter(candidate => candidate.closedHeight === null)) {
    lease.predictedClosedHeight = predictClosedHeight(state.lastWithdrawHeight ?? lease.createdHeight, state.balance, blockRate);
  }

  addEvent(state, block, change, "deposited", { amount: change.amount, denom: state.denom, ...(change.depositor ? { depositor: change.depositor } : {}) });
}

/** The keeper clears an overdrawn account's negative funds before adding a deposit, so only that deposit pays what the leases are still owed, in payment order and as far as it goes. */
function payUnsettledLeases(state: DeploymentAggState, deposited: bigint): void {
  let available = deposited;

  for (const lease of inEscrowPaymentOrder(state.leases.filter(candidate => candidate.unsettled > 0n))) {
    const paid = minBigInt(lease.unsettled, available);
    available -= paid;
    lease.unsettled -= paid;
    lease.balance += paid;
    state.balance -= paid;
    withdrawFromLease(state, lease);
  }
}

function applyDeploymentClose(
  state: DeploymentAggState,
  change: AkashChange,
  block: AkashBlockChanges,
  escrowRules: EscrowRules,
  reason: DeploymentCloseReason
): void {
  if (state.closedHeight !== null) {
    return;
  }
  if (reason === "close_message" && keeperDiscardsOverdrawingClose(state, block.height, escrowRules)) {
    return;
  }
  const payoutSkipped = keeperSkipsClosePayout(state, block.height, escrowRules);
  settleState(state, block, change, escrowRules);
  if (state.closedHeight !== null) {
    return;
  }
  closeDeployment(state, block, reason, payoutSkipped);
  addEvent(state, block, change, "closed", { reason });
}

/** Between akash-node v1.0.0 and v2.2.0 a withdrawal in a block that had already settled the account loaded no payment, so it paid nothing out. */
function keeperSkipsWithdrawal(state: DeploymentAggState, height: number, escrowRules: EscrowRules): boolean {
  const settledInThisBlock = state.lastWithdrawHeight === height;
  return settledInThisBlock && height >= escrowRules.paymentOrderSettlementHeight && height < escrowRules.sameBlockPayoutHeight;
}

/** Until akash-node v2.2.0 a deployment close in a block that had already settled the account loaded no open payment, so it closed the account without paying its leases. */
function keeperSkipsClosePayout(state: DeploymentAggState, height: number, escrowRules: EscrowRules): boolean {
  const settledInThisBlock = state.lastWithdrawHeight === height;
  return settledInThisBlock && height < escrowRules.sameBlockPayoutHeight && !keeperLeavesClosedAccountUnsaved(state, height, escrowRules);
}

/** Before akash-node v1.0.0 the keeper saved a closed account only when it refunded at least one whole unit, so the lease payment closes that followed still found it open and paid. */
function keeperLeavesClosedAccountUnsaved(state: DeploymentAggState, height: number, escrowRules: EscrowRules): boolean {
  return height < escrowRules.paymentOrderSettlementHeight && state.balance < DEC_ONE;
}

/** Between akash-node v1.0.0 and v1.1.0 a deployment close or a lease close whose settlement overdrew the account returned before saving it, so the account stayed unsettled and its payments open. */
function keeperDiscardsOverdrawingClose(state: DeploymentAggState, height: number, escrowRules: EscrowRules): boolean {
  if (height < escrowRules.paymentOrderSettlementHeight || height >= escrowRules.wholeUnitSettlementHeight) {
    return false;
  }
  const accountCopy = { balance: state.balance, lastWithdrawHeight: state.lastWithdrawHeight, closedHeight: state.closedHeight };
  const paymentCopies = inEscrowPaymentOrder(state.leases.filter(hasOpenPayment)).map(lease => ({ ...lease }));
  return settle(accountCopy, paymentCopies, height, escrowRules).overdrawn;
}

/** Between akash-node v1.1.0 and v2.2.0 a lease close in a block that had already settled the deployment found no payment to close, so the payment stayed open, unpaid and accruing. */
function keeperLeavesPaymentOpen(state: DeploymentAggState, height: number, escrowRules: EscrowRules): boolean {
  const settledInThisBlock = state.lastWithdrawHeight === height;
  return settledInThisBlock && height >= escrowRules.wholeUnitSettlementHeight && height < escrowRules.sameBlockPayoutHeight;
}

/** The akash-node v2.2.0 upgrade closed every payment left open on a closed lease as it stood, without settling or paying it. */
function closePaymentsLeftOpen(state: DeploymentAggState, height: number, escrowRules: EscrowRules): void {
  if (height < escrowRules.sameBlockPayoutHeight) {
    return;
  }
  for (const lease of state.leases) {
    lease.paymentLeftOpen = false;
  }
}

function hasOpenPayment(lease: LeaseAggState): boolean {
  return lease.closedHeight === null || lease.paymentLeftOpen;
}

/**
 * Side-effect closes (group close, authz revoke) arrive as chain events rather than messages. The
 * chain settles the escrow account when it closes, so the fallback settles too — a deliberate fix
 * over the legacy indexer, which only stamped the height and let balances drift.
 */
function applyDeploymentCloseEvent(state: DeploymentAggState, change: AkashChange, block: AkashBlockChanges, escrowRules: EscrowRules): void {
  if (state.closedHeight === null && block.height === escrowRules.usdcForcedCloseHeight && state.denom === "uusdc") {
    closeWithoutSettlement(state, block);
    addEvent(state, block, change, "closed", { reason: "close_event" });
    return;
  }
  if (state.closedHeight === null) {
    applyDeploymentClose(state, change, block, escrowRules, "close_event");
    return;
  }
  if (state.closeReason !== "overdrawn") {
    return;
  }
  if (state.closedHeight < block.height) {
    moveOverdrawCloseToChainEvent(state, change, block, state.closedHeight);
  }
  confirmSettlementCloses(state);
}

/** The chain's close event for the deployment settles where every lease and bid the settlement closed stands. */
function confirmSettlementCloses(state: DeploymentAggState): void {
  for (const lease of state.leases) {
    lease.closedBySettlement = false;
  }
  for (const bid of state.bids) {
    bid.closedBySettlement = false;
  }
}

/** The akash-node v1.1.0 upgrade paid no lease of the axlUSDC deployments it closed: it zeroed their balances, recorded each lease's rate times the sum of the block height and the last settlement height as unsettled, and took the total out of the funds. */
function closeWithoutSettlement(state: DeploymentAggState, block: AkashBlockChanges): void {
  const openPayments = state.leases.filter(hasOpenPayment);
  const miscountedBlocks = BigInt(block.height + (state.lastWithdrawHeight ?? 0));
  const miscomputedDebt = decMulInt(sumLeaseRate(openPayments), miscountedBlocks);
  state.balance = state.balance > miscomputedDebt ? state.balance - miscomputedDebt : 0n;
  for (const lease of openPayments) {
    lease.balance = 0n;
    lease.unsettled = decMulInt(lease.price, miscountedBlocks);
  }
  closeDeployment(state, block, "close_event", true);
}

/** The current escrow keeper leaves an account drained by a shortfall under one whole unit open until a later transaction closes it, so the chain's close event outranks the close the settlement computed earlier. */
function moveOverdrawCloseToChainEvent(state: DeploymentAggState, change: AkashChange, block: AkashBlockChanges, overdrawHeight: number): void {
  for (const lease of state.leases.filter(candidate => candidate.closedBySettlement)) {
    lease.closedHeight = block.height;
    lease.closedAt = block.datetime;
  }
  for (const bid of state.bids.filter(candidate => candidate.closedBySettlement)) {
    bid.closedHeight = block.height;
  }
  state.closedHeight = block.height;
  state.closedAt = block.datetime;
  addEvent(state, block, change, "closed", { reason: "overdrawn", overdrawnAtHeight: overdrawHeight });
}

function applyGroupChange(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "groupClosed" | "groupPaused" | "groupStarted" }>,
  block: AkashBlockChanges,
  groupStateValue: GroupStateValue,
  eventType: DeploymentEventType
): void {
  const group = state.groups.find(candidate => candidate.gseq === change.gseq);
  if (!group || group.state === "closed") {
    return;
  }
  group.state = groupStateValue;
  if (groupStateValue === "closed") {
    group.closedHeight = block.height;
  }
  addEvent(state, block, change, eventType, { gseq: change.gseq });
}

function applyBidCreated(state: DeploymentAggState, change: Extract<AkashChange, { kind: "bidCreated" }>, block: AkashBlockChanges): void {
  const bid: BidAggState = {
    gseq: change.key.gseq,
    oseq: change.key.oseq,
    bseq: change.key.bseq,
    provider: change.key.provider,
    price: parsePrice(change.price),
    denom: change.priceDenom,
    state: "open",
    createdHeight: block.height,
    closedHeight: null,
    closedBySettlement: false
  };

  const existingIndex = state.bids.findIndex(candidate => sameLeaseKey(candidate, bid));
  if (existingIndex >= 0) {
    state.bids[existingIndex] = bid;
  } else {
    state.bids.push(bid);
  }

  addEvent(state, block, change, "bid_created", bidEventDetails(change.key, change.price, change.priceDenom));
}

function applyBidClosed(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "bidClosed" }>,
  block: AkashBlockChanges,
  escrowRules: EscrowRules
): void {
  const lease = findOpenLease(state, change.key);
  if (lease) {
    closeLease(state, lease, change, block, escrowRules);
  }

  const bid = state.bids.find(candidate => sameLeaseKey(candidate, change.key));
  if (bid && (bid.state !== "closed" || bid.closedBySettlement)) {
    bid.state = "closed";
    bid.closedHeight = block.height;
    bid.closedBySettlement = false;
  }
  addEvent(state, block, change, "bid_closed", bidEventDetails(change.key));
}

function applyLeaseCreated(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "leaseCreated" }>,
  block: AkashBlockChanges,
  escrowRules: EscrowRules,
  warnings: ReducerWarning[]
): void {
  const bid = state.bids.find(candidate => sameLeaseKey(candidate, change.key));
  const group = state.groups.find(candidate => candidate.gseq === change.key.gseq);
  if (!bid || !group) {
    warnings.push({ code: "AKASH_ORPHAN_REFERENCE", kind: change.kind, owner: change.key.owner, dseq: change.key.dseq, height: block.height });
  }

  const { blockRate } = settleState(state, block, change, escrowRules);
  const price = bid?.price ?? 0n;
  const predicted = predictClosedHeight(block.height, state.balance, blockRate + price);

  const lease: LeaseAggState = {
    gseq: change.key.gseq,
    oseq: change.key.oseq,
    bseq: change.key.bseq,
    provider: change.key.provider,
    price,
    denom: state.denom,
    balance: 0n,
    withdrawn: 0n,
    unsettled: 0n,
    paymentLeftOpen: false,
    predictedClosedHeight: predicted,
    createdHeight: block.height,
    createdAt: block.datetime,
    closedHeight: null,
    closedAt: null,
    closedBySettlement: false,
    ...sumResourceTotals(group?.resources ?? [])
  };
  state.leases.push(lease);

  for (const openLease of state.leases.filter(candidate => candidate.closedHeight === null)) {
    openLease.predictedClosedHeight = predicted;
  }

  if (bid) {
    bid.state = "active";
  }

  closeLosingBids(state, change.key, block.height);

  addEvent(state, block, change, "lease_created", bidEventDetails(change.key, bid ? decToString(bid.price) : undefined, bid?.denom));
}

function applyLeaseClosed(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "leaseClosed" }>,
  block: AkashBlockChanges,
  escrowRules: EscrowRules
): void {
  const lease = findOpenLease(state, change.key);
  if (!lease) {
    return;
  }
  closeLease(state, lease, change, block, escrowRules);
  addEvent(state, block, change, "lease_closed", bidEventDetails(change.key));
}

function applyLeaseWithdrawn(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "leaseWithdrawn" }>,
  block: AkashBlockChanges,
  escrowRules: EscrowRules,
  warnings: ReducerWarning[]
): void {
  const lease = state.leases.find(candidate => sameLeaseKey(candidate, change.key));
  if (!lease) {
    warnings.push({ code: "AKASH_ORPHAN_REFERENCE", kind: change.kind, owner: change.key.owner, dseq: change.key.dseq, height: block.height });
    return;
  }
  const payoutSkipped = keeperSkipsWithdrawal(state, block.height, escrowRules);
  settleState(state, block, change, escrowRules);
  if (!payoutSkipped) {
    withdrawFromLease(state, lease);
  }
  addEvent(state, block, change, "lease_withdrawn", bidEventDetails(change.key));
}

/** A lease closed by the chain without a direct message (its group closed, the order was revoked). Skipped when the close was already applied by the triggering message. */
function applyLeaseClosedEvent(
  state: DeploymentAggState,
  change: Extract<AkashChange, { kind: "leaseClosedEvent" }>,
  block: AkashBlockChanges,
  escrowRules: EscrowRules
): void {
  const matching = state.leases.filter(
    candidate =>
      candidate.gseq === change.gseq &&
      candidate.oseq === change.oseq &&
      candidate.provider === change.provider &&
      (change.bseq === null || candidate.bseq === change.bseq)
  );
  const openLease = matching.find(candidate => candidate.closedHeight === null);
  const lease = openLease ?? matching.find(candidate => candidate.closedBySettlement);
  if (!lease) {
    return;
  }

  if (openLease) {
    closeLease(state, openLease, change, block, escrowRules);
  } else if (isClosedBefore(lease, block.height)) {
    moveLeaseCloseToChainEvent(state, lease, block);
  } else {
    confirmCloseByThisChange(state, lease);
    return;
  }
  addEvent(state, block, change, "lease_closed", {
    gseq: change.gseq,
    oseq: change.oseq,
    bseq: change.bseq ?? lease.bseq,
    provider: change.provider
  });
}

function isClosedBefore(lease: LeaseAggState, height: number): boolean {
  return lease.closedHeight !== null && lease.closedHeight < height;
}

function moveLeaseCloseToChainEvent(state: DeploymentAggState, lease: LeaseAggState, block: AkashBlockChanges): void {
  const bid = state.bids.find(candidate => sameLeaseKey(candidate, lease));
  if (bid?.closedBySettlement) {
    bid.closedHeight = block.height;
  }
  lease.closedHeight = block.height;
  lease.closedAt = block.datetime;
  confirmCloseByThisChange(state, lease);
}

/**
 * Shared close path for lease-terminating changes: settle first, pay out and close the lease, then
 * re-predict the remaining leases at the reduced block rate. Unlike the legacy indexer, the
 * deployment stays open when its last lease closes — the chain keeps the escrow account alive, and
 * actual deployment closes always arrive as a message, an overdraw, or a close event.
 */
function closeLease(state: DeploymentAggState, lease: LeaseAggState, change: AkashChange, block: AkashBlockChanges, escrowRules: EscrowRules): void {
  const settlementDiscarded = keeperDiscardsOverdrawingClose(state, block.height, escrowRules);
  const paymentStaysOpen = settlementDiscarded || keeperLeavesPaymentOpen(state, block.height, escrowRules);
  if (!settlementDiscarded) {
    settleState(state, block, change, escrowRules);
  }
  confirmCloseByThisChange(state, lease);

  if (lease.closedHeight === null) {
    lease.closedHeight = block.height;
    lease.closedAt = block.datetime;
    if (paymentStaysOpen) {
      lease.paymentLeftOpen = true;
    } else {
      withdrawFromLease(state, lease);
    }
  }

  if (state.closedHeight !== null) {
    return;
  }

  const remainingRate = sumLeaseRate(state.leases.filter(hasOpenPayment));
  for (const openLease of state.leases.filter(candidate => candidate.closedHeight === null)) {
    openLease.predictedClosedHeight = predictClosedHeight(state.lastWithdrawHeight ?? openLease.createdHeight, state.balance, remainingRate);
  }
}

/** A lease the change names is closed on the chain at this block, also when the settlement that change triggered overdrew first. */
function confirmCloseByThisChange(state: DeploymentAggState, lease: LeaseAggState): void {
  lease.closedBySettlement = false;
  const bid = state.bids.find(candidate => sameLeaseKey(candidate, lease));
  if (bid) {
    bid.closedBySettlement = false;
  }
}

/** Runs the escrow settlement and, when it overdraws, records the chain's forced close of the deployment and every open lease. */
function settleState(state: DeploymentAggState, block: AkashBlockChanges, change: AkashChange, escrowRules: EscrowRules): { blockRate: bigint } {
  const openPayments = inEscrowPaymentOrder(state.leases.filter(hasOpenPayment));
  const leasesOpenBeforeSettlement = openPayments.filter(lease => lease.closedHeight === null);
  const settleOpenPayments = change.kind === "leaseCreated" ? settleOnLeaseCreation : settle;
  const { blockRate, overdrawn } = settleOpenPayments(state, openPayments, block.height, escrowRules);

  if (overdrawn) {
    for (const lease of leasesOpenBeforeSettlement) {
      lease.closedBySettlement = true;
    }
    for (const lease of openPayments) {
      lease.closedAt ??= block.datetime;
      withdrawFromLease(state, lease);
    }
    state.closedAt = block.datetime;
    state.closeReason = "overdrawn";
    closeOpenBids(state, block.height, true);
    addEvent(state, block, change, "closed", { reason: "overdrawn" });
  }

  return { blockRate };
}

/** The keeper pays a short balance out in the order of its payment keys, the text `gseq/oseq/provider`. */
function inEscrowPaymentOrder(leases: LeaseAggState[]): LeaseAggState[] {
  return [...leases].sort((left, right) => (escrowPaymentKey(left) < escrowPaymentKey(right) ? -1 : 1));
}

function escrowPaymentKey(lease: LeaseAggState): string {
  return `${lease.gseq}/${lease.oseq}/${lease.provider}`;
}

/** The keeper pays out whole units only, and the fraction stays in the lease's balance for good, also once the lease is closed. */
function withdrawFromLease(state: DeploymentAggState, lease: LeaseAggState): void {
  const paid = decFromInt(decTruncateInt(lease.balance));
  lease.balance -= paid;
  lease.withdrawn += paid;
  state.withdrawn += paid;
}

function closeDeployment(state: DeploymentAggState, block: AkashBlockChanges, reason: DeploymentCloseReason, payoutSkipped: boolean): void {
  for (const lease of state.leases.filter(hasOpenPayment)) {
    lease.closedHeight ??= block.height;
    lease.closedAt ??= block.datetime;
    if (!payoutSkipped) {
      lease.paymentLeftOpen = false;
      withdrawFromLease(state, lease);
    }
  }
  closeOpenBids(state, block.height, false);
  state.closedHeight = block.height;
  state.closedAt = block.datetime;
  state.closeReason = reason;
}

/** The chain closes a deployment's open bids with it; the legacy indexer deleted bid rows instead, so this is state the rewrite adds. */
function closeOpenBids(state: DeploymentAggState, height: number, closedBySettlement: boolean): void {
  for (const bid of state.bids) {
    if (bid.state !== "closed") {
      bid.state = "closed";
      bid.closedHeight = height;
      bid.closedBySettlement = closedBySettlement;
    }
  }
}

/** Creating a lease matches and closes the order, so the chain closes every other still-open bid on the same (gseq, oseq). */
function closeLosingBids(state: DeploymentAggState, winning: LeaseSlot, height: number): void {
  for (const bid of state.bids) {
    if (bid.state !== "closed" && bid.gseq === winning.gseq && bid.oseq === winning.oseq && !sameLeaseKey(bid, winning)) {
      bid.state = "closed";
      bid.closedHeight = height;
    }
  }
}

/**
 * The legacy predicted-close formula, `base + ceil(balance / rate)`, on exact math. A zero rate means
 * the balance never depletes; the prediction is pinned to the base height so draining queries treat
 * the lease as expired rather than dividing by zero.
 */
function predictClosedHeight(baseHeight: number, balance: bigint, blockRate: bigint): bigint {
  if (blockRate <= 0n) {
    return BigInt(baseHeight);
  }
  return BigInt(baseHeight) + decCeilInt(decQuo(balance, blockRate));
}

function addEvent(
  state: DeploymentAggState,
  block: AkashBlockChanges,
  change: AkashChange,
  type: DeploymentEventType,
  details: Record<string, unknown> | null
): void {
  const ordinal = state.events.filter(event => event.height === block.height).length;
  state.events.push({ height: block.height, ordinal, txIndex: change.txIndex, msgIndex: change.msgIndex, type, details });
}

function bidEventDetails(key: LeaseSlot, price?: string, denom?: string): Record<string, unknown> {
  return {
    gseq: key.gseq,
    oseq: key.oseq,
    bseq: key.bseq,
    provider: key.provider,
    ...(price !== undefined ? { price } : {}),
    ...(denom !== undefined && denom !== "" ? { denom } : {})
  };
}

function findOpenLease(state: DeploymentAggState, key: LeaseSlot): LeaseAggState | undefined {
  return state.leases.find(candidate => candidate.closedHeight === null && sameLeaseKey(candidate, key));
}

function sameLeaseKey(a: LeaseSlot, b: LeaseSlot): boolean {
  return a.gseq === b.gseq && a.oseq === b.oseq && a.bseq === b.bseq && a.provider === b.provider;
}

function sumGroupTotals(groups: NormalizedGroup[]): ResourceTotals {
  return groups.map(group => sumResourceTotals(group.resources)).reduce(addTotals, emptyTotals());
}

function sumResourceTotals(resources: NormalizedResource[]): ResourceTotals {
  return resources
    .map(resource => ({
      cpuUnits: resource.cpuUnits * resource.count,
      gpuUnits: resource.gpuUnits * resource.count,
      memoryBytes: resource.memoryBytes * resource.count,
      ephemeralStorageBytes: resource.ephemeralStorageBytes * resource.count,
      persistentStorageBytes: resource.persistentStorageBytes * resource.count
    }))
    .reduce(addTotals, emptyTotals());
}

function addTotals(a: ResourceTotals, b: ResourceTotals): ResourceTotals {
  return {
    cpuUnits: a.cpuUnits + b.cpuUnits,
    gpuUnits: a.gpuUnits + b.gpuUnits,
    memoryBytes: a.memoryBytes + b.memoryBytes,
    ephemeralStorageBytes: a.ephemeralStorageBytes + b.ephemeralStorageBytes,
    persistentStorageBytes: a.persistentStorageBytes + b.persistentStorageBytes
  };
}

function emptyTotals(): ResourceTotals {
  return { cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0 };
}

/** Bid prices are integer coins through v1beta2 and DecCoin decimal strings from v1beta3; a malformed price degrades to zero like the legacy `?? 0`. */
function parsePrice(price: string): bigint {
  try {
    return decFromString(price);
  } catch {
    return 0n;
  }
}
