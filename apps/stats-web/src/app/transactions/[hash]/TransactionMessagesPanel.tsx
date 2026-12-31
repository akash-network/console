import { useState } from "react";

import { TransactionMessageItem } from "./TransactionMessageItem";

import { Panel, PanelTitle } from "@/components/stats/Panel";
import { ShowMoreButton } from "@/components/stats/ShowMoreButton";
import { findFailedMessage } from "@/lib/messageSummary/messageSummary";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

/** A transaction can hold hundreds. */
const MESSAGES_PER_STEP = 20;

export function TransactionMessagesPanel({ transaction: { messages, events, error } }: { transaction: ExplorerTransactionDetail }) {
  const [messageCount, setMessageCount] = useState(MESSAGES_PER_STEP);
  const failedIndex = messages.length > 1 ? findFailedMessage(error) : undefined;

  return (
    <Panel label="Messages" className="flex flex-col gap-2 px-5 py-5 sm:px-6">
      <PanelTitle>
        {messages.length === 1 ? "What it does" : "What it does, step by step"}
        {messages.length > 1 && <span className="font-normal text-faint"> {messages.length}</span>}
      </PanelTitle>
      <ol className="flex flex-col divide-y divide-muted">
        {messages.slice(0, messageCount).map(message => (
          <TransactionMessageItem
            key={message.index}
            message={message}
            events={messages.length === 1 ? events : events.filter(({ msgIndex }) => msgIndex === message.index)}
            hasFailed={message.index === failedIndex}
          />
        ))}
      </ol>
      {messages.length > messageCount && <ShowMoreButton subject="messages" onClick={() => setMessageCount(messageCount + MESSAGES_PER_STEP)} />}
    </Panel>
  );
}
