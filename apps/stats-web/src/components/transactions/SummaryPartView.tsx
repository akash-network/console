import type { ReactNode } from "react";

import { AccountLink } from "@/components/AccountLink";
import { Link } from "@/components/Link/Link";
import { channelName } from "@/lib/chainRoutes/chainRoutes";
import type { Coin } from "@/lib/coins/coins";
import { formatCoins } from "@/lib/coins/coins";
import type { SummaryPart } from "@/lib/messageSummary/messageSummary";
import { shorten } from "@/lib/messageSummary/messageSummary";
import { formatAddress } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useChainRoutes, useExplorerValidators, useTokens, useTokenUnits } from "@/queries";

export function SummaryPartView({ part }: { part: SummaryPart }) {
  if (typeof part === "string") return part;

  switch (part.kind) {
    case "account":
      return <AccountLink address={part.address} />;
    case "validator":
      return <ValidatorLink operatorAddress={part.operatorAddress} />;
    case "deployment":
      return (
        <>
          deployment <Link href={UrlService.deployment(part.owner, part.dseq)}>{part.dseq}</Link>
        </>
      );
    case "proposal":
      return <Link href={UrlService.proposal(part.id)}>proposal {part.id}</Link>;
    case "coins":
      return <CoinAmounts coins={part.coins} />;
    case "chain":
      return <ChainLink channel={part.channel} />;
    case "arrivedToken":
      return <ArrivedTokenAmount amount={part.amount} path={part.path} />;
    case "code":
      return <CodeText>{part.text}</CodeText>;
  }
}

function CoinAmounts({ coins }: { coins: Coin[] }) {
  const units = useTokenUnits();

  return <span className="font-medium">{formatCoins(coins, units)}</span>;
}

/** By its symbol only when its whole path is a known one, since any chain can call a token of its own `uakt`. */
function ArrivedTokenAmount({ amount, path }: { amount: string; path: string }) {
  const { data } = useTokens();
  const token = data?.tokens.find(token => token.path === path);

  if (token?.symbol) return <CoinAmounts coins={[{ denom: token.denom, amount }]} />;

  return (
    <>
      {amount} of another chain&apos;s token <CodeText>{shorten(path)}</CodeText>
    </>
  );
}

function ChainLink({ channel }: { channel: number }) {
  const { data } = useChainRoutes();
  const chainName = data?.channels.find(route => route.channel === channel)?.chainName;

  return (
    <Link href={UrlService.chain(channel)} title={channelName(channel)}>
      {chainName ?? `another chain over ${channelName(channel)}`}
    </Link>
  );
}

function CodeText({ children }: { children: ReactNode }) {
  return <span className="break-all font-mono text-xs">{children}</span>;
}

function ValidatorLink({ operatorAddress }: { operatorAddress: string }) {
  const { data: validators } = useExplorerValidators();
  const moniker = validators?.find(validator => validator.operatorAddress === operatorAddress)?.moniker;

  return (
    <Link href={UrlService.validator(operatorAddress)} title={operatorAddress} className={moniker ? undefined : "font-mono"}>
      {moniker || formatAddress(operatorAddress)}
    </Link>
  );
}
