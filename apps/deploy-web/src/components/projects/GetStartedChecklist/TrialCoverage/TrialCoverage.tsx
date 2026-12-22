"use client";
import { useTrialStatus } from "@src/components/billing-usage/TrialStatusPanel/useTrialStatus";
import { UsdValue } from "@src/components/billing-usage/UsdValue/UsdValue";
import { useTrialGate } from "@src/components/deployments/ConfigureDeployment/ConfigurationPane/HardwareSection/useTrialGate/useTrialGate";
import { useServices } from "@src/context/ServicesProvider";
import { useWalletBalance } from "@src/hooks/useWalletBalance";

export const DEPENDENCIES = { useWalletBalance, useTrialStatus, useTrialGate, useServices, UsdValue };

export function TrialCoverage({ dependencies: d = DEPENDENCIES }: { dependencies?: typeof DEPENDENCIES }) {
  const { balance } = d.useWalletBalance();
  const { daysLeft, deploymentDurationHours } = d.useTrialStatus();
  const { isGpuLocked } = d.useTrialGate();
  const { publicConfig } = d.useServices();
  const creditUsd = balance?.totalDeploymentGrantsUSD;
  const maxCpu = publicConfig.NEXT_PUBLIC_MANAGED_WALLET_TRIAL_MAX_CPU;
  const maxMemoryGi = publicConfig.NEXT_PUBLIC_MANAGED_WALLET_TRIAL_MAX_MEMORY_GI;
  const sizeLimits = [maxCpu > 0 && `${maxCpu} CPU`, maxMemoryGi > 0 && `${maxMemoryGi} GiB of memory`].filter(Boolean).join(" and ");

  const items = [
    !!creditUsd && {
      key: "credit",
      content: (
        <>
          <d.UsdValue value={creditUsd} /> of free credit
        </>
      )
    },
    daysLeft !== null && { key: "days", content: daysLeft === 1 ? "1 day left" : `${daysLeft} days left` },
    { key: "duration", content: `Each deployment runs up to ${deploymentDurationHours} hours` },
    !!sizeLimits && { key: "size", content: `Apps up to ${sizeLimits}` },
    { key: "gpu", content: isGpuLocked ? "GPUs need credits" : "High-end GPUs need credits" }
  ].filter(item => !!item);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
      <span id="trial-coverage-title" className="font-semibold text-foreground">
        Your free trial
      </span>
      <ul aria-labelledby="trial-coverage-title" className="flex flex-wrap gap-2">
        {items.map(item => (
          <li key={item.key} className="rounded-full border border-border bg-card px-2.5 py-1">
            {item.content}
          </li>
        ))}
      </ul>
    </div>
  );
}
