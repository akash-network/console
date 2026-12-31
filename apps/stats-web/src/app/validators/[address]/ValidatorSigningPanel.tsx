import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import type { BlockSignature, ValidatorDetail } from "@/services/explorer-api/explorer-api.service";

const SIGNATURES: Record<BlockSignature["signature"], { label: string; className: string }> = {
  commit: { label: "Signed", className: "bg-emerald-500" },
  nil: { label: "Signed for no block", className: "bg-amber-500" },
  missed: { label: "Missed", className: "bg-akash" },
  none: { label: "Not in the active set", className: "bg-muted" }
};
const PROPOSED_CLASS = "ring-2 ring-foreground ring-offset-1 ring-offset-card";

export function ValidatorSigningPanel({ validator: { uptime, recentBlocks } }: { validator: ValidatorDetail }) {
  const { signatures } = recentBlocks;
  const shownStates = new Set(signatures.map(({ signature }) => signature));
  const countedBlocks = uptime.signed + uptime.missed;
  const hasPart = signatures.some(({ signature, proposed }) => signature !== "none" || proposed);

  return (
    <Panel label="Signed blocks" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <PanelTitle>Signed blocks</PanelTitle>
        {countedBlocks > 0 && (
          <span className="font-mono text-[11px] text-faint">
            {formatNumber(uptime.missed)} missed of the last {formatNumber(countedBlocks)}
          </span>
        )}
      </div>

      {!hasPart ? (
        <p className="text-sm text-muted-foreground">
          {signatures.length === 0 ? "No signatures are recorded yet." : `Not in the active set for the latest ${formatNumber(signatures.length)} blocks.`}
        </p>
      ) : (
        <>
          <ol aria-label="Latest blocks" className="grid grid-cols-[repeat(20,minmax(0,1fr))] gap-1.5 sm:gap-2">
            {signatures.map(({ height, signature, proposed }) => {
              const description = `Block ${formatNumber(height)}: ${SIGNATURES[signature].label.toLowerCase()}${proposed ? ", proposed" : ""}`;

              return (
                <li key={height}>
                  <Link
                    href={UrlService.block(height)}
                    aria-label={description}
                    title={description}
                    className={cn("block aspect-square rounded-[3px] hover:opacity-70", SIGNATURES[signature].className, proposed && PROPOSED_CLASS)}
                  />
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
            {Object.entries(SIGNATURES)
              .filter(([signature]) => shownStates.has(signature as BlockSignature["signature"]))
              .map(([signature, { label, className }]) => (
                <LegendItem key={signature} label={label} className={className} />
              ))}
            {signatures.some(({ proposed }) => proposed) && <LegendItem label="Proposed" className={PROPOSED_CLASS} />}
            <span className="text-faint sm:ml-auto">Newest first</span>
          </div>
        </>
      )}
    </Panel>
  );
}

function LegendItem({ label, className }: { label: string; className: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn("h-2 w-2 rounded-[2px]", className)} aria-hidden />
      {label}
    </span>
  );
}
