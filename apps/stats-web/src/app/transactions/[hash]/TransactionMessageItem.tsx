import { useMemo, useState } from "react";

import { MessageFieldList } from "./MessageFieldList";

import { DynamicReactJson } from "@/components/DynamicJsonView";
import { SummaryPartView } from "@/components/transactions/SummaryPartView";
import type { WrappedMessage } from "@/lib/messageData/messageData";
import { isRecord, normalizeMessageData } from "@/lib/messageData/messageData";
import { toMessageFields } from "@/lib/messageFields/messageFields";
import type { SummaryPart } from "@/lib/messageSummary/messageSummary";
import { describeMessage, listExecutedMessages } from "@/lib/messageSummary/messageSummary";
import { messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { cn } from "@/lib/utils";
import type { ExplorerTransactionDetail } from "@/services/explorer-api/explorer-api.service";

type View = "details" | "raw";

const VIEWS: { view: View; label: string }[] = [
  { view: "details", label: "Details" },
  { view: "raw", label: "Raw data" }
];

interface Props {
  message: ExplorerTransactionDetail["messages"][number];
  events: ExplorerTransactionDetail["events"];
  hasFailed: boolean;
}

export function TransactionMessageItem({ message, events, hasFailed }: Props) {
  const [openView, setOpenView] = useState<View>();
  const normalized = useMemo(() => ({ type: message.type, data: normalizeMessageData(message.data) }), [message]);
  const summary = describeMessage(normalized, events);
  const shownView = openView ?? (summary ? undefined : "details");
  const label = messageTypeLabel(message.type);

  return (
    <li aria-label={label} className="flex flex-col gap-2 py-3.5 text-sm last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 title={message.type} className="font-mono text-[11px] font-medium uppercase tracking-[0.06em] text-faint">
          {label}
          {hasFailed && <span className="text-akash"> · Failed here</span>}
        </h3>
        {isRecord(message.data) && (
          <div className="flex gap-3">
            {VIEWS.map(({ view, label }) => (
              <button
                key={view}
                type="button"
                aria-expanded={shownView === view}
                onClick={() => setOpenView(shownView === view ? undefined : view)}
                className={cn("text-xs hover:text-foreground", shownView === view ? "text-foreground" : "text-muted-foreground")}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {summary && <Sentence parts={summary} />}
      <ExecutedMessages messages={listExecutedMessages(normalized)} />
      {!isRecord(message.data) && <p className="text-muted-foreground">What this message holds is not available.</p>}

      {isRecord(message.data) && shownView === "details" && (
        <div className="rounded-md bg-nested px-4 py-3">
          <MessageFieldList fields={toMessageFields(normalized.data)} />
        </div>
      )}
      {isRecord(message.data) && shownView === "raw" && (
        <div className="overflow-x-auto break-all rounded-md bg-nested px-4 py-3">
          <DynamicReactJson src={message.data} />
        </div>
      )}
    </li>
  );
}

function ExecutedMessages({ messages }: { messages: WrappedMessage[] }) {
  if (messages.length === 0) return null;

  return (
    <ul className="flex flex-col gap-1.5 border-l pl-4">
      {messages.map((message, index) => {
        const summary = describeMessage(message);

        return (
          <li key={index} className="flex flex-col gap-1.5">
            {summary ? <Sentence parts={summary} /> : messageTypeLabel(message.type)}
            <ExecutedMessages messages={listExecutedMessages(message)} />
          </li>
        );
      })}
    </ul>
  );
}

function Sentence({ parts }: { parts: SummaryPart[] }) {
  return (
    <p className="leading-relaxed [&_a]:underline [&_a]:decoration-border-strong [&_a]:underline-offset-4">
      {parts.map((part, index) => (
        <SummaryPartView key={index} part={part} />
      ))}
    </p>
  );
}
