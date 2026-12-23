"use client";
import type { ReactNode } from "react";
import { Address, CustomTooltip } from "@akashnetwork/ui/components";
import { QrCode } from "lucide-react";

import { AddressQrCode } from "./AddressQrCode";

import { Link } from "@/components/Link/Link";
import { SectionNav } from "@/components/SectionNav";
import { Eyebrow } from "@/components/stats/Panel";
import { UrlService } from "@/lib/urlUtils";
import { useAddressHoldings, useAddressName, useExplorerValidators } from "@/queries";
import type { AddressHoldings } from "@/services/explorer-api/explorer-api.service";

export type AddressTab = "address" | "activity" | "transactions" | "deployments";

export function ExplorerAddressFrame({ address, page, children }: { address: string; page: AddressTab; children: ReactNode }) {
  const { data: holdings } = useAddressHoldings(address);
  const { data: validators } = useExplorerValidators();
  const known = useAddressName(address);
  const validator = validators?.find(({ accountAddress }) => accountAddress === address);
  const isNamed = !!known && known.kind !== "validator";
  const accountKind = holdings && accountKindText(holdings.account);

  return (
    <div className="flex flex-col gap-5 pt-7">
      <header className="flex flex-col gap-3">
        <Eyebrow>Account</Eyebrow>
        <div className="flex items-start gap-3">
          <h1 className="min-w-0 break-all font-mono text-base font-semibold leading-snug sm:text-xl">
            <Address address={address} isCopyable disableTruncate showIcon className="text-foreground" />
          </h1>
          <CustomTooltip title={<AddressQrCode address={address} />}>
            <QrCode aria-label="QR code" className="mt-1 h-4 w-4 flex-none text-muted-foreground" />
          </CustomTooltip>
        </div>
        {(isNamed || accountKind || validator) && (
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {isNamed && (
              <span className="text-[13px] font-medium text-foreground">
                {known.name}
                {known.source && (
                  <a href={known.source} target="_blank" rel="noreferrer" className="ml-2 text-xs font-normal text-muted-foreground hover:text-akash">
                    Source of this name
                  </a>
                )}
              </span>
            )}
            {accountKind && <span>{accountKind}</span>}
            {validator && (
              <span>
                Runs the validator <Link href={UrlService.validator(validator.operatorAddress)}>{validator.moniker ?? validator.operatorAddress}</Link>
              </span>
            )}
          </p>
        )}
      </header>

      <SectionNav<AddressTab>
        label="Account"
        current={page}
        sections={[
          { section: "address", label: "Overview", href: UrlService.address(address) },
          { section: "activity", label: "Activity", href: UrlService.addressActivity(address) },
          { section: "transactions", label: "Transactions", href: UrlService.addressTransactions(address) },
          { section: "deployments", label: "Deployments", href: UrlService.addressDeployments(address) }
        ]}
      />

      {children}
    </div>
  );
}

function accountKindText(account: AddressHoldings["account"]) {
  if (account?.type === "module") return `Belongs to the chain's ${account.moduleName} module`;
  if (account?.type === "vesting") return "Vesting account";
}
