import { parseCoins } from "@src/pipeline/balance/coin-amount";
import type { ModuleAddressRegistry, ModuleRole } from "@src/pipeline/balance/module-address-registry";
import { UNTRACKED_ACCOUNT_ADDRESSES } from "@src/pipeline/balance/module-address-registry";
import type { BalanceReason } from "@src/pipeline/balance/reason-classifier";
import { classifyReason } from "@src/pipeline/balance/reason-classifier";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";

/** A single balance movement before its address is interned to an account id. Deltas come only from coin_spent/coin_received. */
export interface DerivedBalanceChange {
  address: string;
  counterpartyAddress: string | null;
  denom: string;
  delta: bigint;
  reason: BalanceReason;
  height: number;
  txIndex: number | null;
  eventIndex: number;
}

const BLOCK_SCOPE = "block";

/** A slash burns from the staking pools, so a slashing block's burn leg only counts as the slash when its holder is one of those pools. */
const STAKING_POOL_ROLES: ReadonlySet<ModuleRole> = new Set(["bonded_tokens_pool", "not_bonded_tokens_pool"]);

interface ParsedTransfer {
  sender: string;
  recipient: string;
  coins: Map<string, bigint>;
}

/**
 * Per-scope classification context: the transfers to correlate a counterparty against, plus which addresses
 * minted/burned and whether a slash occurred. `slashed` is scope-wide because a `slash` event names the
 * validator, not the staking pool whose coins actually move, so it is only trusted to reclassify the
 * coincident burn leg (see `deriveBalanceChanges`), never every movement sharing the scope.
 */
interface ScopeContext {
  transfers: ParsedTransfer[];
  minters: Set<string>;
  burners: Set<string>;
  slashed: boolean;
  /** The coins of each commission withdrawal, as the chain spells them on the payout's own coin events. */
  commissionPayouts: Set<string>;
}

interface EventSource {
  events: DecodedEvent[];
  txIndex: number | null;
}

function emptyScope(): ScopeContext {
  return { transfers: [], minters: new Set(), burners: new Set(), slashed: false, commissionPayouts: new Set() };
}

function scopeKeyOf(event: DecodedEvent): number | string {
  return event.msgIndex ?? BLOCK_SCOPE;
}

function buildScopeContexts(events: DecodedEvent[]): Map<number | string, ScopeContext> {
  const scopes = new Map<number | string, ScopeContext>();
  const scopeOf = (event: DecodedEvent) => {
    const key = scopeKeyOf(event);
    const existing = scopes.get(key);
    if (existing) {
      return existing;
    }
    const created = emptyScope();
    scopes.set(key, created);
    return created;
  };

  for (const event of events) {
    const scope = scopeOf(event);
    if (event.type === "transfer") {
      scope.transfers.push({
        sender: event.attributes.sender,
        recipient: event.attributes.recipient,
        coins: new Map(parseCoins(event.attributes.amount ?? "").map(coin => [coin.denom, coin.amount]))
      });
    } else if (event.type === "coinbase" && event.attributes.minter) {
      scope.minters.add(event.attributes.minter);
    } else if (event.type === "burn" && event.attributes.burner) {
      scope.burners.add(event.attributes.burner);
    } else if (event.type === "slash") {
      scope.slashed = true;
    } else if (event.type === "withdraw_commission") {
      scope.commissionPayouts.add(event.attributes.amount);
    }
  }

  return scopes;
}

function correlateCounterparty(scope: ScopeContext, holder: string, denom: string, amount: bigint, direction: "spent" | "received"): string | null {
  const matchesHolder = (transfer: ParsedTransfer) => (direction === "spent" ? transfer.sender === holder : transfer.recipient === holder);
  const other = (transfer: ParsedTransfer) => (direction === "spent" ? transfer.recipient : transfer.sender);

  const byAmount = scope.transfers.find(transfer => matchesHolder(transfer) && transfer.coins.get(denom) === amount);
  const byDenom = scope.transfers.find(transfer => matchesHolder(transfer) && transfer.coins.has(denom));
  const byHolder = scope.transfers.find(matchesHolder);
  const match = byAmount ?? byDenom ?? byHolder;

  return match ? other(match) : null;
}

/**
 * Turns a block's coin events into ordered balance movements. Deltas come solely from `coin_spent`
 * (holder −amount) and `coin_received` (holder +amount); `transfer`/`coinbase`/`burn`/`slash` only
 * inform the counterparty and reason. Untracked system accounts' own legs are left out after numbering, so
 * they still count toward the event index and still show up as counterparties. The `event_index` is a deterministic block-wide sequence — each tx
 * in ascending order, its coin events in array order expanded per denom, then block-level events — so a
 * re-derivation of the same block reproduces the exact `(height, event_index)` idempotency keys.
 */
export function deriveBalanceChanges(block: DecodedBlock, registry: ModuleAddressRegistry): DerivedBalanceChange[] {
  const sources: EventSource[] = [
    ...[...block.transactions].sort((a, b) => a.index - b.index).map(tx => ({ events: tx.events, txIndex: tx.index })),
    { events: block.blockEvents, txIndex: null }
  ];

  const changes: DerivedBalanceChange[] = [];
  let eventIndex = 0;

  for (const source of sources) {
    const scopes = buildScopeContexts(source.events);

    for (const event of source.events) {
      const direction = event.type === "coin_spent" ? "spent" : event.type === "coin_received" ? "received" : null;
      if (!direction) {
        continue;
      }

      const holder = direction === "spent" ? event.attributes.spender : event.attributes.receiver;
      const scope = scopes.get(scopeKeyOf(event)) ?? emptyScope();
      const holderRole = registry.roleOf(holder);
      const isInTransaction = source.txIndex !== null;
      const isCommissionPayout = scope.commissionPayouts.has(event.attributes.amount);
      const isMint = direction === "received" && scope.minters.has(holder);
      const isBurn = direction === "spent" && scope.burners.has(holder);
      const isSlash = scope.slashed && isBurn && holderRole !== undefined && STAKING_POOL_ROLES.has(holderRole);

      for (const coin of parseCoins(event.attributes.amount ?? "")) {
        const counterpartyAddress = correlateCounterparty(scope, holder, coin.denom, coin.amount, direction);
        const reason = classifyReason(
          {
            address: holder,
            counterpartyAddress,
            denom: coin.denom,
            isMint,
            isBurn,
            isSlash,
            isCredit: direction === "received",
            isInTransaction,
            isCommissionPayout
          },
          registry
        );

        changes.push({
          address: holder,
          counterpartyAddress,
          denom: coin.denom,
          delta: direction === "spent" ? -coin.amount : coin.amount,
          reason,
          height: block.height,
          txIndex: source.txIndex,
          eventIndex: eventIndex++
        });
      }
    }
  }

  return dropCancellingBlockLevelPairs(changes).filter(change => !UNTRACKED_ACCOUNT_ADDRESSES.has(change.address));
}

/** Every block passes the new mint through the mint module in an exact +X/−X block-level pair, which leaves the balance unchanged, so it is not stored. */
function dropCancellingBlockLevelPairs(changes: DerivedBalanceChange[]): DerivedBalanceChange[] {
  const unmatched = new Map<string, number[]>();
  const cancelled = new Set<number>();

  changes.forEach((change, position) => {
    if (change.txIndex !== null) {
      return;
    }
    const legKey = (delta: bigint) => `${change.address}|${change.denom}|${change.reason}|${delta}`;
    const opposite = unmatched.get(legKey(-change.delta));
    const partner = opposite?.shift();
    if (partner === undefined) {
      unmatched.set(legKey(change.delta), [...(unmatched.get(legKey(change.delta)) ?? []), position]);
      return;
    }
    cancelled.add(partner).add(position);
  });

  return changes.filter((_, position) => !cancelled.has(position));
}
