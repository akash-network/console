"use client";
import { Link } from "@/components/Link/Link";
import { tokenLabel } from "@/lib/coins/coins";
import { UrlService } from "@/lib/urlUtils";
import { useTokenUnits } from "@/queries";

/** A token by its symbol and the chain it came through, or by its shortened denom when no registry names it. */
export function TokenLink({ denom }: { denom: string }) {
  const units = useTokenUnits();
  const unit = units.get(denom);

  return (
    <span className="min-w-0 truncate" title={denom}>
      <Link href={UrlService.token(denom)} className={unit ? "font-medium text-foreground hover:text-akash hover:no-underline" : "font-mono"}>
        {unit?.symbol ?? tokenLabel(denom)}
      </Link>
      {unit?.via && <span className="text-muted-foreground"> via {unit.via}</span>}
    </span>
  );
}
