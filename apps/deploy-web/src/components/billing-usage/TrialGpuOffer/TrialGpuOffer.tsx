"use client";

import Link from "next/link";

import { useWallet } from "@src/context/WalletProvider";
import { useCoversOpeningDeposit } from "@src/hooks/useCoversOpeningDeposit/useCoversOpeningDeposit";

export const DEPENDENCIES = { useWallet, useCoversOpeningDeposit };

const HOURS_PER_DAY = 24;

const MAX_HOURS_SHOWN_AS_HOURS = 48;

type Props = {
  /** Unknown until the GPU is one we have a price for, e.g. when none was picked. */
  hourlyPriceUsd?: number;
  isGpuOnlyPrice?: boolean;
  /** A deployment without a GPU that the trial can start. */
  deploymentUrl: string;
  offersWayBack: boolean;
  onBackToTrial: () => void;
  dependencies?: typeof DEPENDENCIES;
};

export function TrialGpuOffer({ hourlyPriceUsd, isGpuOnlyPrice = false, deploymentUrl, offersWayBack, onBackToTrial, dependencies: d = DEPENDENCIES }: Props) {
  const { topUpMinAmountUsd } = d.useWallet();
  const canDeployOnTrial = d.useCoversOpeningDeposit();

  return (
    <section aria-label="What this GPU costs" className="space-y-3 rounded-lg border p-4 text-sm">
      {hourlyPriceUsd ? (
        <div className="space-y-1">
          <p className="font-medium">
            {isGpuOnlyPrice ? "The GPUs for this deployment cost" : "This GPU deployment costs"} about {formatUsd(hourlyPriceUsd)} an hour (
            {formatUsd(hourlyPriceUsd * HOURS_PER_DAY)} a day).{isGpuOnlyPrice && " CPU, memory and storage are extra."}
          </p>
          <p className="text-muted-foreground">
            The smallest top-up, {formatUsd(topUpMinAmountUsd)}, {isGpuOnlyPrice ? "covers the GPUs alone for" : "runs it for"}{" "}
            {describeRuntime(topUpMinAmountUsd / hourlyPriceUsd)}.
          </p>
        </div>
      ) : (
        <p className="font-medium">The smallest top-up is {formatUsd(topUpMinAmountUsd)}.</p>
      )}
      {offersWayBack && canDeployOnTrial && (
        <p className="text-muted-foreground">
          Not ready to pay? Your free trial still runs deployments without a GPU.{" "}
          <Link href={deploymentUrl} onClick={onBackToTrial} className="font-medium text-foreground underline underline-offset-4">
            Deploy Hello World instead
          </Link>
        </p>
      )}
    </section>
  );
}

function describeRuntime(hours: number): string {
  if (hours < 1) return "less than an hour";
  if (hours <= MAX_HOURS_SHOWN_AS_HOURS) {
    const wholeHours = Math.floor(hours);
    return `about ${wholeHours} ${wholeHours === 1 ? "hour" : "hours"}`;
  }
  return `about ${Math.floor(hours / HOURS_PER_DAY)} days`;
}

function formatUsd(amount: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}
