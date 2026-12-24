import type { BlockEventLog } from "@src/db/schema";
import type { ExplorerEvent } from "@src/events/explorer-events";

/** Authz emits one of these whenever it saves or deletes a grant, so every change to a grant, whoever made it, carries one. */
export const GRANT_EVENT_TYPES = ["cosmos.authz.v1beta1.EventGrant", "cosmos.authz.v1beta1.EventRevoke"];

export interface GrantFilter {
  granter: string;
  grantee: string;
  msgTypeUrl: string;
}

export interface GrantChangeInBlock {
  txIndex: number;
  msgIndex: number;
  spentByGranter: string[];
  receivedByGranter: string[];
}

/** The messages of one block that changed the grant, in block order, each with the granter's coins its bank events moved. */
export function findGrantChangesInEventLog(log: BlockEventLog, filter: GrantFilter): GrantChangeInBlock[] {
  return log.transactions
    .toSorted((a, b) => a.index - b.index)
    .flatMap(transaction =>
      grantMessageIndexes(transaction.events, filter).map(msgIndex => ({
        txIndex: transaction.index,
        msgIndex,
        spentByGranter: granterCoins(transaction.events, msgIndex, "coin_spent", "spender", filter.granter),
        receivedByGranter: granterCoins(transaction.events, msgIndex, "coin_received", "receiver", filter.granter)
      }))
    );
}

/** Typed events carry their values JSON-encoded, which is how the grant's parties and message type are matched. */
function grantMessageIndexes(events: ExplorerEvent[], { granter, grantee, msgTypeUrl }: GrantFilter): number[] {
  const msgIndexes = events
    .filter(
      event =>
        GRANT_EVENT_TYPES.includes(event.type) &&
        hasAttribute(event, "granter", JSON.stringify(granter)) &&
        hasAttribute(event, "grantee", JSON.stringify(grantee)) &&
        hasAttribute(event, "msg_type_url", JSON.stringify(msgTypeUrl))
    )
    .flatMap(event => event.msgIndex ?? []);

  return [...new Set(msgIndexes)].sort((a, b) => a - b);
}

function granterCoins(events: ExplorerEvent[], msgIndex: number, eventType: string, ownerKey: string, granter: string): string[] {
  return events
    .filter(event => event.type === eventType && event.msgIndex === msgIndex && hasAttribute(event, ownerKey, granter))
    .toSorted((a, b) => a.index - b.index)
    .flatMap(event => event.attributes.filter(([key]) => key === "amount").map(([, amount]) => amount));
}

function hasAttribute(event: ExplorerEvent, key: string, value: string): boolean {
  return event.attributes.some(([attributeKey, attributeValue]) => attributeKey === key && attributeValue === value);
}
