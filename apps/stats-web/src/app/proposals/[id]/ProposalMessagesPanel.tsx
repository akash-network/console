import { AddressLink } from "@/components/AddressLink";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { toRequestedChanges } from "@/lib/proposalMessages/proposalMessages";
import { useTokenUnits } from "@/queries";
import type { ProposalDetail } from "@/services/explorer-api/explorer-api.service";

export function ProposalMessagesPanel({ messages }: { messages: ProposalDetail["messages"] }) {
  const units = useTokenUnits();

  return (
    <Panel label="Requested changes" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Requested changes</PanelTitle>
      {messages.map((message, index) => {
        const changes = toRequestedChanges(message, units);

        return (
          <div key={index} className="flex flex-col gap-3 border-t border-muted pt-4 first-of-type:border-0 first-of-type:pt-0">
            <h3 className="text-[13px] font-medium">{messageTypeLabel(message.type)}</h3>
            {changes.length > 0 && (
              <dl className="grid gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-[minmax(120px,max-content)_minmax(0,1fr)]">
                {changes.map(({ label, value }) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="mb-1.5 break-all font-mono text-xs leading-5 sm:mb-0">
                      {value.startsWith("akash1") ? <AddressLink address={value} /> : value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            <details className="text-xs">
              <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">Raw message</summary>
              <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-nested p-4 font-mono text-[11px] leading-relaxed">
                {message.content
                  ? JSON.stringify({ "@type": message.type, ...message.content }, null, 2)
                  : `${message.type}\n\nThe content is too large to show.`}
              </pre>
            </details>
          </div>
        );
      })}
    </Panel>
  );
}
