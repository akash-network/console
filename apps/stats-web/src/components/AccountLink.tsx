"use client";
import { Link } from "@/components/Link/Link";
import { formatAddress } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useAddressName } from "@/queries";

/** An account by its known name or shortened address; a validator picks its own name, so the name alone could pass for an exchange. */
export function AccountLink({ address }: { address: string }) {
  const known = useAddressName(address);

  return (
    <Link href={UrlService.address(address)} title={address} className={known ? "font-sans" : "font-mono"}>
      {known?.name ?? formatAddress(address)}
      {known?.kind === "validator" && <span className="ml-1.5 text-muted-foreground">(validator)</span>}
    </Link>
  );
}
