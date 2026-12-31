import type { MessageTypeCount } from "@/services/explorer-api/explorer-api.service";

export interface MessageKind {
  /** The message's name without its module and version, such as `MsgCreateBid`. */
  name: string;
  label: string;
  transactionCount: number;
  failedCount: number;
}

/** The part of a type URL that stays the same from one version of the message to the next. */
export function messageNameOf(typeUrl: string) {
  return typeUrl.slice(typeUrl.lastIndexOf(".") + 1);
}

/** Turns `/cosmos.distribution.v1beta1.MsgCommunityPoolSpend` into `Community pool spend`. */
export function messageTypeLabel(typeUrl: string) {
  const name = messageNameOf(typeUrl)
    .replace(/^Msg/, "")
    .replace(/Proposal$/, "");
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Adds up the versions of each message over the recent days the counts cover, the most used first. */
export function toMessageKinds(types: MessageTypeCount[]): MessageKind[] {
  const kinds = new Map<string, MessageKind>();

  for (const { type, recentTransactionCount, recentFailedCount } of types) {
    const name = messageNameOf(type);
    const kind = kinds.get(name) ?? { name, label: messageTypeLabel(type), transactionCount: 0, failedCount: 0 };
    kinds.set(name, { ...kind, transactionCount: kind.transactionCount + recentTransactionCount, failedCount: kind.failedCount + recentFailedCount });
  }

  return Array.from(kinds.values()).sort((a, b) => b.transactionCount - a.transactionCount);
}

/** Every message once, by label; `selected` is kept even when the chain never had it, so that a filter from a link always shows. */
export function toMessageOptions(types: MessageTypeCount[], selected: string | undefined) {
  const names = new Set([...types.map(({ type }) => messageNameOf(type)), ...(selected ? [selected] : [])]);

  return Array.from(names, name => ({ value: name, label: messageTypeLabel(name) })).sort((a, b) => a.label.localeCompare(b.label));
}
