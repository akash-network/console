import type { paths } from "@akashnetwork/console-api-types";

import { useServices } from "@src/context/ServicesProvider";
import type { ProfileGpuModelType, ServiceType } from "@src/types";

export const DEPENDENCIES = { useServices };

type GpuPrice = paths["/v1/gpu-prices"]["get"]["responses"][200]["content"]["application/json"]["models"][number];

export function useGpuHourlyPriceEstimate(services: ServiceType[] | undefined, dependencies: typeof DEPENDENCIES = DEPENDENCIES): number | undefined {
  const { api } = dependencies.useServices();
  const { data } = api.v1.listGpuPrices.useQuery(undefined, { enabled: !!services });

  return services && data ? estimateGpuHourlyPriceUsd(services, data.models) : undefined;
}

/** Answers nothing unless every GPU the deployment asks for has a market price, so a partial or "any GPU" figure never passes for the whole cost. */
export function estimateGpuHourlyPriceUsd(services: ServiceType[], gpuPrices: GpuPrice[]): number | undefined {
  let totalUsd = 0;

  for (const service of services) {
    const gpuCount = service.profile.hasGpu ? service.profile.gpu ?? 0 : 0;
    if (!gpuCount) continue;

    const pricePerGpuUsd = findCheapestPricePerGpuUsd(service.profile.gpuModels ?? [], gpuPrices);
    if (pricePerGpuUsd === undefined) return undefined;

    totalUsd += pricePerGpuUsd * gpuCount * service.count;
  }

  return totalUsd || undefined;
}

function findCheapestPricePerGpuUsd(acceptedModels: ProfileGpuModelType[], gpuPrices: GpuPrice[]): number | undefined {
  if (!acceptedModels.length || acceptedModels.some(accepted => !accepted.name)) return undefined;

  const mediansPerAcceptedModel = acceptedModels.map(accepted => gpuPrices.flatMap(gpu => (gpu.price && isSameGpu(accepted, gpu) ? [gpu.price.med] : [])));
  if (mediansPerAcceptedModel.some(medians => !medians.length)) return undefined;

  return Math.min(...mediansPerAcceptedModel.flat());
}

/** An SDL names an interface by family (`sxm`), the price list by generation (`SXM4`). */
function isSameGpu(accepted: ProfileGpuModelType, gpu: GpuPrice): boolean {
  return (
    gpu.vendor === accepted.vendor &&
    gpu.model === accepted.name &&
    (!accepted.memory || gpu.ram === accepted.memory) &&
    (!accepted.interface || gpu.interface.toLowerCase().startsWith(accepted.interface.toLowerCase()))
  );
}
