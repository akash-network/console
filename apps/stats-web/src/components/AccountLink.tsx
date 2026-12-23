"use client";
import { Link } from "@/components/Link/Link";
import { formatAddress } from "@/lib/statsFormat/statsFormat";
import { UrlService } from "@/lib/urlUtils";
import { cn } from "@/lib/utils";
import { useAddressName } from "@/queries";

/** An account by the name it is known under, or by its shortened address. */
export function AccountLink({ address, className }: { address: string; className?: string }) {
  const known = useAddressName(address);

  return (
    <Link href={UrlService.address(address)} title={address} className={cn(known && "font-sans", className)}>
      {known?.name ?? formatAddress(address)}
    </Link>
  );
}
