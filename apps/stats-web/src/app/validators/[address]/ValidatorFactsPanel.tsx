import type { ReactNode } from "react";

import { Link } from "@/components/Link/Link";
import { Panel, PanelTitle } from "@/components/stats/Panel";
import type { TokenUnits } from "@/lib/coins/coins";
import { formatCoins } from "@/lib/coins/coins";
import { EMPTY_VALUE, formatNumber, formatShare } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { toValidatorWebsiteUrl } from "@/lib/validatorWebsiteUrl/validatorWebsiteUrl";
import { useTokenUnits } from "@/queries";
import type { ValidatorDetail } from "@/services/explorer-api/explorer-api.service";

export function ValidatorFactsPanel({ validator }: { validator: ValidatorDetail }) {
  const units = useTokenUnits();
  const websiteUrl = toValidatorWebsiteUrl(validator.website ?? undefined);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {(validator.details || validator.website || validator.securityContact) && (
        <FactsPanel title="About">
          {validator.details && <p className="break-words text-sm text-muted-foreground">{validator.details}</p>}
          {validator.website && (
            <LongFact label="Website">
              {websiteUrl ? (
                <a href={websiteUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-akash hover:underline">
                  {validator.website}
                </a>
              ) : (
                validator.website
              )}
            </LongFact>
          )}
          {validator.securityContact && <LongFact label="Security contact">{validator.securityContact}</LongFact>}
        </FactsPanel>
      )}

      <FactsPanel title="Stake and rewards">
        <Fact label="Delegators">{formatNumber(validator.delegatorCount)}</Fact>
        <Fact label="Own stake">{formatUakt(validator.selfDelegation)}</Fact>
        <Fact label="Minimum own stake">{formatUakt(validator.minSelfDelegation)}</Fact>
        <Fact label="Unclaimed rewards">{formatWholeCoins(validator.outstandingRewards, units)}</Fact>
        <Fact label="Of which commission">{formatWholeCoins(validator.accumulatedCommission, units)}</Fact>
        <Fact label="Maximum commission">{formatRate(validator.commission.maxRate)}</Fact>
        <Fact label="Maximum daily rise">{formatRate(validator.commission.maxChangeRate)}</Fact>
      </FactsPanel>

      <FactsPanel title="Addresses">
        <LongFact label="Operator">{validator.operatorAddress}</LongFact>
        {validator.accountAddress && (
          <LongFact label="Account">
            <Link href={UrlService.address(validator.accountAddress)}>{validator.accountAddress}</Link>
          </LongFact>
        )}
        {validator.consensusAddress && <LongFact label="Consensus">{validator.consensusAddress}</LongFact>}
        {validator.hexAddress && <LongFact label="Consensus, hex">{validator.hexAddress}</LongFact>}
      </FactsPanel>
    </div>
  );
}

function FactsPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Panel label={title} className="flex flex-col gap-3.5 px-5 py-5">
      <PanelTitle>{title}</PanelTitle>
      <dl className="flex flex-col gap-3 text-xs">{children}</dl>
    </Panel>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="flex-none text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-mono">{children}</dd>
    </div>
  );
}

function LongFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-all font-mono leading-relaxed">{children}</dd>
    </div>
  );
}

function formatUakt(amount: string | null) {
  return amount === null ? EMPTY_VALUE : formatCoins([{ denom: "uakt", amount }]);
}

/** Rewards carry 18 decimals of the smallest unit, which nobody can withdraw. */
function formatWholeCoins(coins: ValidatorDetail["outstandingRewards"], units: TokenUnits) {
  if (!coins) return EMPTY_VALUE;

  return (
    formatCoins(
      coins.map(({ denom, amount }) => ({ denom, amount: amount.split(".")[0] })),
      units
    ) || "None"
  );
}

function formatRate(rate: string | null) {
  return formatShare(rate === null ? undefined : Number(rate));
}
