import { z } from "@hono/zod-openapi";
import { inject, singleton } from "tsyringe";

import { PROVIDER_CONFIG, type ProviderConfig } from "@src/provider/providers/config.provider";

const ResourceTotalsSchema = z.object({
  active: z.number(),
  pending: z.number(),
  available: z.number(),
  total: z.number()
});

const NetworkCapacityResponseSchema = z.object({
  activeProviderCount: z.number().int(),
  nodeCount: z.number().int(),
  resources: z.object({
    cpu: ResourceTotalsSchema,
    gpu: ResourceTotalsSchema,
    memory: ResourceTotalsSchema,
    storage: z.object({
      ephemeral: ResourceTotalsSchema,
      persistent: ResourceTotalsSchema,
      total: ResourceTotalsSchema
    })
  })
});

const GpuDeviceSchema = z.object({
  vendor: z.string(),
  name: z.string(),
  modelId: z.string(),
  interface: z.string(),
  memorySize: z.string()
});

const GpuNodesResponseSchema = z.object({
  data: z.array(
    z.object({
      owner: z.string(),
      hostUri: z.string(),
      name: z.string(),
      gpuAllocatable: z.number().int(),
      gpuAllocated: z.number().int(),
      gpus: z.array(GpuDeviceSchema)
    })
  )
});

export type ResourceTotals = z.infer<typeof ResourceTotalsSchema>;
export type InventoryNetworkCapacity = z.infer<typeof NetworkCapacityResponseSchema>;
export type InventoryGpuDevice = z.infer<typeof GpuDeviceSchema>;
export type InventoryGpuNode = z.infer<typeof GpuNodesResponseSchema>["data"][number];

@singleton()
export class ProviderInventoryCapacityHttpService {
  readonly #config: ProviderConfig;

  constructor(@inject(PROVIDER_CONFIG) config: ProviderConfig) {
    this.#config = config;
  }

  async findNetworkCapacity({ graceMinutes }: { graceMinutes: number }): Promise<InventoryNetworkCapacity> {
    return NetworkCapacityResponseSchema.parse(await this.#get("/v1/network-capacity", { graceMinutes }));
  }

  async findGpuNodes({ signedByAnyOf, graceMinutes }: { signedByAnyOf?: string[]; graceMinutes: number }): Promise<InventoryGpuNode[]> {
    const signedBy = signedByAnyOf?.length ? signedByAnyOf.join(",") : undefined;

    return GpuNodesResponseSchema.parse(await this.#get("/v1/gpu-nodes", { signedBy, graceMinutes })).data;
  }

  async #get(path: string, params: Record<string, string | number | undefined>): Promise<unknown> {
    const url = new URL(path, this.#config.PROVIDER_INVENTORY_API_URL);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const response = await fetch(url, { signal: AbortSignal.timeout(this.#config.PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS) });

    if (!response.ok) {
      throw new Error(`Provider inventory returned ${response.status} for ${url.pathname}${url.search}`);
    }

    return await response.json();
  }
}
