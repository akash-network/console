import type { ReactNode } from "react";

import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import { ValidatorName } from "@/components/ValidatorName";
import { useNow } from "@/hooks/useNow";
import { formatCoins, sumCoins } from "@/lib/coins/coins";
import { formatAgo, formatDateTime, formatNumber } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useTokenUnits } from "@/queries";
import type { ExplorerBlock } from "@/services/explorer-api/explorer-api.service";

export function BlockFactsPanel({ block: { height, datetime, hash, parentHash, proposer, transactions } }: { block: ExplorerBlock }) {
  const now = useNow(1000);
  const units = useTokenUnits();
  const time = new Date(datetime).getTime();
  const failedCount = transactions.filter(({ code }) => code !== 0).length;
  const gasUsed = transactions.reduce((total, transaction) => total + transaction.gasUsed, 0);
  const gasWanted = transactions.reduce((total, transaction) => total + transaction.gasWanted, 0);

  return (
    <Panel label="Details" className="flex flex-col gap-4 px-5 py-5 sm:px-6">
      <PanelTitle>Details</PanelTitle>
      <dl className="flex flex-col gap-3 text-[13px]">
        <Fact label="Time">
          {formatDateTime(time)} <span className="text-faint">({formatAgo(time, now)})</span>
        </Fact>
        <Fact label="Proposer">
          <span className="flex font-sans">
            <ValidatorName validator={{ ...proposer, hexAddress: proposer.address }} />
          </span>
        </Fact>
        <Fact label="Hash">{hash}</Fact>
        <Fact label="Previous hash">
          {parentHash ? <Link href={UrlService.block(height - 1)}>{parentHash}</Link> : height === 1 ? "None, this is the first block" : "Not recorded"}
        </Fact>
        <Fact label="Transactions">
          {formatNumber(transactions.length)}
          {failedCount > 0 && <span className="text-faint"> ({formatNumber(failedCount)} failed)</span>}
        </Fact>
        {transactions.length > 0 && (
          <>
            <Fact label="Gas used">
              {formatNumber(gasUsed)} <span className="text-faint">of {formatNumber(gasWanted)} asked for</span>
            </Fact>
            <Fact label="Fees">{formatCoins(sumCoins(transactions.flatMap(({ fee }) => fee)), units) || "None"}</Fact>
          </>
        )}
      </dl>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all font-mono text-xs leading-relaxed">{children}</dd>
    </div>
  );
}
