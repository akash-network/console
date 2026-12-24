import { SummaryPartView } from "@/components/transactions/SummaryPartView";
import type { MessageField } from "@/lib/messageFields/messageFields";

export function MessageFieldList({ fields }: { fields: MessageField[] }) {
  return (
    <dl className="flex flex-col gap-2 text-xs">
      {fields.map((field, index) =>
        "fields" in field ? (
          <div key={index} className="flex flex-col gap-2">
            <dt className="text-muted-foreground">{field.label}</dt>
            <dd className="border-l pl-4">
              <MessageFieldList fields={field.fields} />
            </dd>
          </div>
        ) : (
          <div key={index} className="grid gap-x-4 gap-y-0.5 sm:grid-cols-[170px_minmax(0,1fr)]">
            <dt className="break-all text-muted-foreground">{field.label}</dt>
            <dd className="min-w-0 break-all font-mono">
              <SummaryPartView part={field.value} />
            </dd>
          </div>
        )
      )}
    </dl>
  );
}
