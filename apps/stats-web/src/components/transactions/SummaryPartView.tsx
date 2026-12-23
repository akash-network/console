import { AccountLink } from "@/components/AccountLink";
import { Link } from "@/components/Link/Link";
import { formatCoins } from "@/lib/coins/coins";
import type { SummaryPart } from "@/lib/messageSummary/messageSummary";
import { formatAddress } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useExplorerValidators } from "@/queries";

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
      return <span className="font-medium">{formatCoins(part.coins)}</span>;
    case "code":
      return <span className="break-all font-mono text-xs">{part.text}</span>;
  }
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
