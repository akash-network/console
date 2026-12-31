import { Panel, PanelTitle } from "@/components/stats/Panel";
import { SummaryPartView } from "@/components/transactions/SummaryPartView";
import type { SettingGroup } from "@/lib/networkSettings/networkSettings";

export function SettingGroupPanel({ group: { title, settings } }: { group: SettingGroup }) {
  return (
    <Panel label={title} className="flex flex-col gap-3 px-5 py-5 sm:px-6">
      <PanelTitle>{title}</PanelTitle>
      <dl className="flex flex-col text-[13px]">
        {settings.map(({ label, field, value }) => (
          <div key={field} className="flex items-baseline justify-between gap-4 border-b border-muted py-2.5 last:border-b-0 last:pb-0">
            <dt className="flex min-w-0 flex-col gap-1">
              {label}
              <span className="break-all font-mono text-[11px] text-faint">{field.split(".").slice(1).join(".")}</span>
            </dt>
            <dd className="flex max-w-[55%] flex-none flex-col items-end gap-1 text-right font-mono text-xs tabular-nums">
              {value.map((part, index) => (
                <span key={index}>
                  <SummaryPartView part={part} />
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
