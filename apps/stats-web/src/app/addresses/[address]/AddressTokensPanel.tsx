import { Panel, PanelTitle } from "@/components/stats/Panel";
import { TokenLink } from "@/components/TokenLink";
import type { TokenRow } from "@/lib/addressHoldings/addressHoldings";
import { formatWholeAmount } from "@/lib/coins/coins";
import { formatUsdAmount } from "@/lib/statsFormat/statsFormat";
import { useTokenUnits } from "@/queries";

export function AddressTokensPanel({ tokens }: { tokens: TokenRow[] }) {
  const units = useTokenUnits();

  return (
    <Panel label="Tokens" className="flex flex-col gap-3 px-5 py-5">
      <PanelTitle>Tokens</PanelTitle>
      <ul className="flex flex-col">
        {tokens.map(({ denom, unit, total, usd }) => (
          <li key={denom} className="flex items-baseline justify-between gap-3 border-b border-muted py-2.5 text-xs last:border-b-0 last:pb-0">
            <TokenLink denom={denom} />
            <span className="flex flex-none flex-col items-end gap-1 font-mono tabular-nums">
              <span>
                {formatWholeAmount({ denom, amount: total }, units)}
                {unit && ` ${unit.symbol}`}
              </span>
              {usd !== undefined && <span className="text-[11px] text-muted-foreground">{formatUsdAmount(usd)}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
