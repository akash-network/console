import { messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { EMPTY_VALUE } from "@/lib/statsFormat/statsFormat";
import type { ExplorerTransaction } from "@/services/explorer-api/explorer-api.service";

export function TransactionType({ messages }: Pick<ExplorerTransaction, "messages">) {
  return (
    <span title={messages.map(({ type }) => messageTypeLabel(type)).join(", ")} className="font-sans text-[13px]">
      {messages.length > 0 ? messageTypeLabel(messages[0].type) : EMPTY_VALUE}
      {messages.length > 1 && <span className="text-faint"> +{messages.length - 1}</span>}
    </span>
  );
}

export function TransactionResultLabel({ code, error }: Pick<ExplorerTransaction, "code" | "error">) {
  return (
    <span title={error ?? undefined} className={code === 0 ? "text-muted-foreground" : "text-akash"}>
      {code === 0 ? "Success" : "Failed"}
    </span>
  );
}
