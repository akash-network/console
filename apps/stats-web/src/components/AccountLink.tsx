"use client";
import { Link } from "@/components/Link/Link";
import { formatAddress } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { useAddressName } from "@/queries";

/** An account by the name it is known under, or by its shortened address. */
export function AccountLink({ address }: { address: string }) {
  const known = useAddressName(address);

  return (
    <Link href={UrlService.address(address)} title={address} className={known ? "font-sans" : "font-mono"}>
      {known?.name ?? formatAddress(address)}
    </Link>
  );
}
