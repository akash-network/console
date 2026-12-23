import { Panel, PanelTitle } from "@/components/stats/Panel";
import type { TokenRow } from "@/lib/addressHoldings/addressHoldings";
import { formatCoin } from "@/lib/coins/coins";
import { formatAddress, formatUsdAmount } from "@/lib/statsFormat/statsFormat";

export function AddressTokensPanel({ tokens }: { tokens: TokenRow[] }) {
  return (
    <Panel label="Tokens" className="flex flex-col gap-3 px-5 py-5">
      <PanelTitle>Tokens</PanelTitle>
      <ul className="flex flex-col">
        {tokens.map(({ denom, symbol, total, usd }) => (
          <li key={denom} className="flex items-baseline justify-between gap-3 border-b border-muted py-2.5 text-xs last:border-b-0 last:pb-0">
            <span className="min-w-0 truncate font-medium" title={denom}>
              {symbol ?? (denom.length > 20 ? formatAddress(denom) : denom)}
            </span>
            <span className="flex flex-none flex-col items-end gap-1 font-mono tabular-nums">
              <span>{symbol ? formatCoin({ denom, amount: total }) : Number(total).toLocaleString("en-US")}</span>
              {usd !== undefined && <span className="text-[11px] text-muted-foreground">{formatUsdAmount(usd)}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
