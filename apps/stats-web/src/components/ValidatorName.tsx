import { Link } from "@/components/Link/Link";
import { initialsOf } from "@/lib/chainActivity/chainActivity";
import { formatHash } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import type { BlockSigner } from "@/services/explorer-api/explorer-api.service";

/** A validator that is no longer known is shown by its consensus address, which has no page to open. */
export function ValidatorName({ validator: { hexAddress, operatorAddress, moniker } }: { validator: Omit<BlockSigner, "avatarUrl"> }) {
  const name = moniker || formatHash(hexAddress);
  const content = (
    <>
      <span
        aria-hidden
        className="flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border border-border-strong bg-muted font-mono text-[9px] font-medium text-muted-foreground"
      >
        {initialsOf(name)}
      </span>
      <span className="truncate leading-normal">{name}</span>
    </>
  );

  if (!operatorAddress) return <span className="flex min-w-0 items-center gap-2.5 text-muted-foreground">{content}</span>;

  return (
    <Link href={UrlService.validator(operatorAddress)} className="flex min-w-0 items-center gap-2.5 text-foreground hover:text-akash hover:no-underline">
      {content}
    </Link>
  );
}
