import { asRecord, asString } from "@src/akash/json";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";
import type { SinkTransferKey, SinkTransferResolution, SinkTransferStatusChange } from "@src/sink/sink-transfer-state";

const EVENT_TYPE_PREFIX = "akash.sink.v1.";
const TOTALS_UPDATED = `${EVENT_TYPE_PREFIX}EventTotalsUpdated`;
const TRANSFER_CREATED = `${EVENT_TYPE_PREFIX}EventTransferCreated`;
const VOID_ORDERED = `${EVENT_TYPE_PREFIX}EventVoidOrdered`;
const MINT_CONFIRMED = `${EVENT_TYPE_PREFIX}EventMintConfirmed`;
const VOID_CONFIRMED = `${EVENT_TYPE_PREFIX}EventVoidConfirmed`;
const REPORT_CONFLICT = `${EVENT_TYPE_PREFIX}EventReportConflict`;
const OUTCOME_REPORTED = `${EVENT_TYPE_PREFIX}EventOutcomeReported`;
const TRANSFER_RESOLVED = `${EVENT_TYPE_PREFIX}EventTransferResolved`;
const TRANSFER_REFUNDED = `${EVENT_TYPE_PREFIX}EventTransferRefunded`;

const TRANSFER_EVENT_TYPES = new Set([
  TRANSFER_CREATED,
  VOID_ORDERED,
  MINT_CONFIRMED,
  VOID_CONFIRMED,
  REPORT_CONFLICT,
  OUTCOME_REPORTED,
  TRANSFER_RESOLVED,
  TRANSFER_REFUNDED
]);

/** Every x/sink event the handler reads, for the decoder's event filter. */
export const SINK_EVENT_TYPES = [TOTALS_UPDATED, ...TRANSFER_EVENT_TYPES];

const RESOLUTIONS = new Map<unknown, SinkTransferResolution>([
  ["DECISION_RESTART", "restart"],
  ["DECISION_CONFIRM_MINT", "confirmMint"],
  ["DECISION_CONFIRM_VOID", "confirmVoid"]
]);

const END_BLOCK_MODE = "EndBlock";
/** Amount columns are numeric(38, 0), so a longer value would fail the insert and halt indexing. */
const AMOUNT_PATTERN = /^\d{1,38}$/;
const INTEGER_PATTERN = /^\d+$/;
/** Count and sequence columns are 32-bit, so a larger value would fail the insert and halt indexing. */
const MAX_INTEGER = 2_147_483_647;

export interface SinkTotals {
  pendingAmount: string;
  pendingCount: number;
  mintedAmount: string;
  mintedCount: number;
  voidedAmount: string;
  voidedCount: number;
  refundPendingAmount: string;
  refundPendingCount: number;
  refundedAmount: string;
  refundedCount: number;
}

export interface SinkTransferCreation {
  kind: "created";
  key: SinkTransferKey;
  owner: string;
  recipient: string;
  amount: string;
}

/** `ordinal` is the event's position among the block's transfer events in the order they are folded, so a row can tell which of them it already carries. */
export type SinkTransferChange = (SinkTransferCreation | SinkTransferStatusChange) & { ordinal: number };

export interface SinkBlockChanges {
  height: number;
  totals: SinkTotals | null;
  transferChanges: SinkTransferChange[];
  warnings: string[];
}

/**
 * Follows the legacy indexer so both report the same rows: successful transactions are read in order and the
 * block-level events after them, and of a block's totals the end-block event wins over the last transaction's,
 * which wins over the begin-block one.
 */
export function deriveSinkChanges(block: DecodedBlock): SinkBlockChanges {
  const warnings: string[] = [];
  const transferChanges: SinkTransferChange[] = [];
  const scan: TransferScan = { ordinal: 0 };
  let totals: SinkTotals | null = null;

  for (const tx of block.transactions) {
    if (tx.code !== 0) {
      continue;
    }
    totals = readLastTotals(tx.events, block.height, warnings) ?? totals;
    transferChanges.push(...readTransferChanges(tx.events, block.height, scan, warnings));
  }

  const { beforeTransactions, afterTransactions } = findBlockLevelTotalsEvents(block.blockEvents);
  const blockLevelEvent = afterTransactions ?? beforeTransactions;
  const blockLevelTotals = blockLevelEvent ? parseTotals(blockLevelEvent, block.height, warnings) : null;
  if (blockLevelTotals && (afterTransactions || !totals)) {
    totals = blockLevelTotals;
  }
  transferChanges.push(...readTransferChanges(block.blockEvents, block.height, scan, warnings));

  return { height: block.height, totals, transferChanges, warnings };
}

export function collectSinkAddresses(blocks: SinkBlockChanges[]): Set<string> {
  const addresses = new Set<string>();
  for (const block of blocks) {
    for (const change of block.transferChanges) {
      if (change.kind === "created") {
        addresses.add(change.owner);
      }
    }
  }
  return addresses;
}

function readLastTotals(events: readonly DecodedEvent[], height: number, warnings: string[]): SinkTotals | null {
  const lastTotalsEvent = events.findLast(event => event.type === TOTALS_UPDATED);
  return lastTotalsEvent ? parseTotals(lastTotalsEvent, height, warnings) : null;
}

function findBlockLevelTotalsEvents(blockEvents: readonly DecodedEvent[]): { beforeTransactions?: DecodedEvent; afterTransactions?: DecodedEvent } {
  const totalsEvents = blockEvents.filter(event => event.type === TOTALS_UPDATED);
  return {
    beforeTransactions: totalsEvents.findLast(event => event.attributes.mode !== END_BLOCK_MODE),
    afterTransactions: totalsEvents.findLast(event => event.attributes.mode === END_BLOCK_MODE)
  };
}

function parseTotals(event: DecodedEvent, height: number, warnings: string[]): SinkTotals | null {
  const { attributes } = event;
  const totals = {
    pendingAmount: parseCoinAmount(attributes.pending_amount),
    pendingCount: parseInteger(parseJson(attributes.pending_count)),
    mintedAmount: parseCoinAmount(attributes.minted_amount),
    mintedCount: parseInteger(parseJson(attributes.minted_count)),
    voidedAmount: parseCoinAmount(attributes.voided_amount),
    voidedCount: parseInteger(parseJson(attributes.voided_count)),
    refundPendingAmount: parseCoinAmount(attributes.refund_pending_amount),
    refundPendingCount: parseInteger(parseJson(attributes.refund_pending_count)),
    refundedAmount: parseCoinAmount(attributes.refunded_amount),
    refundedCount: parseInteger(parseJson(attributes.refunded_count))
  };

  if (!isComplete(totals)) {
    warnings.push(`height=${height} type=${event.type}: malformed totals`);
    return null;
  }
  return totals;
}

function isComplete(totals: { [K in keyof SinkTotals]: SinkTotals[K] | null }): totals is SinkTotals {
  return Object.values(totals).every(value => value !== null);
}

interface TransferScan {
  ordinal: number;
}

/** A report that settles or blocks a transfer follows a confirmation or conflict event in its message, so a report without one can only restart the settlement under a new reporter policy. */
function readTransferChanges(events: readonly DecodedEvent[], height: number, scan: TransferScan, warnings: string[]): SinkTransferChange[] {
  const changes: SinkTransferChange[] = [];
  let settledTransfer: SinkTransferKey | null = null;

  for (const event of events) {
    if (!TRANSFER_EVENT_TYPES.has(event.type)) {
      continue;
    }
    const ordinal = scan.ordinal++;
    const key = parseTransferKey(event.attributes.id);
    if (!key) {
      warnings.push(malformed(height, ordinal, event.type));
      continue;
    }

    if (event.type === OUTCOME_REPORTED) {
      if (!isSameTransfer(settledTransfer, key)) {
        changes.push({ kind: "reportedWithoutSettlement", key, ordinal });
      }
      settledTransfer = null;
      continue;
    }
    if (event.type === MINT_CONFIRMED || event.type === VOID_CONFIRMED || event.type === REPORT_CONFLICT) {
      settledTransfer = key;
    }
    if (event.type === REPORT_CONFLICT) {
      continue;
    }

    const change = readChange(event, key);
    if (change) {
      changes.push({ ...change, ordinal });
    } else {
      warnings.push(malformed(height, ordinal, event.type));
    }
  }

  return changes;
}

function malformed(height: number, ordinal: number, eventType: string): string {
  return `height=${height} ordinal=${ordinal} type=${eventType}: malformed transfer event`;
}

function readChange(event: DecodedEvent, key: SinkTransferKey): SinkTransferCreation | SinkTransferStatusChange | null {
  switch (event.type) {
    case TRANSFER_CREATED:
      return readCreation(key, event.attributes);
    case TRANSFER_RESOLVED:
      return readResolution(key, event.attributes);
    case VOID_ORDERED:
      return { kind: "voidOrdered", key };
    case MINT_CONFIRMED:
      return { kind: "mintConfirmed", key };
    case VOID_CONFIRMED:
      return { kind: "voidConfirmed", key };
    default:
      return { kind: "refunded", key };
  }
}

function readResolution(key: SinkTransferKey, attributes: Record<string, string>): SinkTransferStatusChange | null {
  const resolution = RESOLUTIONS.get(parseJson(attributes.decision));
  return resolution ? { kind: "resolved", key, resolution } : null;
}

function readCreation(key: SinkTransferKey, attributes: Record<string, string>): SinkTransferCreation | null {
  const owner = asString(asRecord(parseJson(attributes.id))?.owner);
  const recipient = asString(parseJson(attributes.recipient));
  const amount = parseCoinAmount(attributes.amount);
  if (!owner || !recipient || !amount) {
    return null;
  }
  return { kind: "created", key, owner, recipient, amount };
}

function parseTransferKey(rawId: string | undefined): SinkTransferKey | null {
  const id = asRecord(parseJson(rawId));
  const height = parseInteger(id?.height);
  const sequence = parseInteger(id?.sequence);
  return height === null || sequence === null ? null : { height, sequence };
}

function isSameTransfer(left: SinkTransferKey | null, right: SinkTransferKey): boolean {
  return left?.height === right.height && left.sequence === right.sequence;
}

function parseCoinAmount(raw: string | undefined): string | null {
  const amount = asRecord(parseJson(raw))?.amount;
  return typeof amount === "string" && AMOUNT_PATTERN.test(amount) ? amount : null;
}

function parseInteger(value: unknown): number | null {
  if (typeof value !== "string" || !INTEGER_PATTERN.test(value)) {
    return null;
  }
  const integer = Number(value);
  return integer <= MAX_INTEGER ? integer : null;
}

function parseJson(raw: string | undefined): unknown {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
