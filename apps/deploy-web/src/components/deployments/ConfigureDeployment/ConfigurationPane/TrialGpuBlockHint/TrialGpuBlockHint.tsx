import type { FC } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { useSearchParams } from "next/navigation";

import { BlockedGpuAlternatives } from "@src/components/deployments/BlockedGpuAlternatives/BlockedGpuAlternatives";
import { useServices } from "@src/context/ServicesProvider";
import type { SdlBuilderFormValuesType } from "@src/types";
import { hasTrialBlockedGpu, requestsAnyGpu } from "@src/utils/deploymentData/v1beta3";
import { useUnhostableConfiguration } from "../../UnhostableConfigurationProvider/UnhostableConfigurationProvider";

export const DEPENDENCIES = { BlockedGpuAlternatives, useServices, useSearchParams };

type Props = {
  isGpuLocked?: boolean;
  dependencies?: typeof DEPENDENCIES;
};

/** Rendered only for a restricted (trial) account, so it answers just whether this deployment asks for a GPU the trial blocks. */
export const TrialGpuBlockHint: FC<Props> = ({ isGpuLocked = false, dependencies: d = DEPENDENCIES }) => {
  const { control } = useFormContext<SdlBuilderFormValuesType>();
  const services = useWatch({ control, name: "services" });
  const { publicConfig } = d.useServices();
  const searchParams = d.useSearchParams();
  const { isUnhostable, onRequestHardware } = useUnhostableConfiguration();

  const isBlocked = isGpuLocked
    ? requestsAnyGpu({ services })
    : hasTrialBlockedGpu({ services }, publicConfig.NEXT_PUBLIC_MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS);
  if (!isBlocked) return null;

  return (
    <d.BlockedGpuAlternatives
      templateId={searchParams?.get("templateId") ?? undefined}
      placement="configure"
      services={services}
      {...(isGpuLocked ? { isEveryGpuLocked: true } : {})}
      {...(isUnhostable ? { isUnhostable, onRequestHardware } : {})}
    />
  );
};
