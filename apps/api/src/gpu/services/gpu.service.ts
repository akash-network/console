import type { HttpClient } from "@akashnetwork/http-sdk";
import { minutesToSeconds } from "date-fns";
import uniqBy from "lodash/uniqBy";
import { inject, singleton } from "tsyringe";

import { Memoize, memoizeAsync } from "@src/caching/helpers";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { ProviderInventoryDelegationService } from "@src/provider/services/provider-inventory-delegation/provider-inventory-delegation.service";
import { ProviderInventoryGraphDataService } from "@src/provider/services/provider-inventory-graph-data/provider-inventory-graph-data.service";
import type { ProviderConfigGpusType } from "@src/types/gpu";
import { type GpuBreakdownQuery } from "../http-schemas/gpu.schema";
import type { GpuNodeFilter, GpuNodeRow } from "../lib/gpu-node-rows/gpu-node-rows";
import { GPU_MODELS_HTTP_CLIENT } from "../providers/gpu-models-client.provider";
import { GpuRepository } from "../repositories/gpu.repository";
import { GpuFormattingService } from "./gpu-formatting/gpu-formatting.service";
import { ProviderInventoryGpuNodesService } from "./provider-inventory-gpu-nodes/provider-inventory-gpu-nodes.service";

/** A one-year breakdown of every model takes about 2 MB of heap, and the cache charges each entry a flat 1 KiB, so its entry count is its only real bound. */
export const GPU_BREAKDOWN_CACHE_ENTRIES = 50;

interface OfferedGpuModel {
  vendor: string;
  model: string;
}

@singleton()
export class GpuService {
  constructor(
    private readonly gpuRepository: GpuRepository,
    private readonly gpuFormattingService: GpuFormattingService,
    @inject(GPU_MODELS_HTTP_CLIENT) private readonly httpClient: HttpClient,
    private readonly providerInventoryGraphDataService: ProviderInventoryGraphDataService,
    private readonly providerInventoryDelegationService: ProviderInventoryDelegationService,
    private readonly providerInventoryGpuNodesService: ProviderInventoryGpuNodesService
  ) {}

  async getGpuList({ providerAddress, providerHostUri, vendor, model, memorySize }: GpuNodeFilter = {}) {
    const filter = { providerAddress, providerHostUri, vendor, model, memorySize };
    const gpuNodes = await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GPUS,
      route: "/v1/gpu",
      fromProviderInventory: () => this.providerInventoryGpuNodesService.getGpuList(filter),
      fromLegacy: () => this.gpuRepository.getGpuList(filter)
    });

    const response = {
      gpus: {
        total: {
          allocatable: gpuNodes.map(x => x.allocatable).reduce((acc, x) => acc + x, 0),
          allocated: gpuNodes.map(x => x.allocated).reduce((acc, x) => acc + x, 0)
        },
        details: Object.create(null) as { [key: string]: { model: string; ram: string; interface: string; allocatable: number; allocated: number }[] }
      }
    };

    for (const gpuNode of gpuNodes) {
      const vendorName = gpuNode.vendor ?? "<UNKNOWN>";
      if (!(vendorName in response.gpus.details)) {
        response.gpus.details[vendorName] = [];
      }

      const existing = response.gpus.details[vendorName].find(
        x => x.model === gpuNode.modelName && x.interface === gpuNode.interface && x.ram === gpuNode.memorySize
      );

      if (existing) {
        existing.allocatable += gpuNode.allocatable;
        existing.allocated += gpuNode.allocated;
      } else {
        response.gpus.details[vendorName].push({
          model: gpuNode.modelName,
          ram: gpuNode.memorySize,
          interface: gpuNode.interface,
          allocatable: gpuNode.allocatable,
          allocated: gpuNode.allocated
        });
      }
    }

    for (const vendorName in response.gpus.details) {
      response.gpus.details[vendorName] = response.gpus.details[vendorName].sort(
        (a, b) => a.model.localeCompare(b.model) || a.ram.localeCompare(b.ram) || a.interface.localeCompare(b.interface)
      );
    }

    return response;
  }

  /** The catalog as published, keyed by the pci ids `mapProviderConfig` drops, which is what identifies a card the driver reports. */
  @Memoize({ ttlInSeconds: minutesToSeconds(2) })
  async getGpuModelCatalog(): Promise<ProviderConfigGpusType> {
    const response = await this.httpClient.get<ProviderConfigGpusType>("/gpus.json");
    return response.data;
  }

  /** Fetches on its own rather than through `getGpuModelCatalog`, since nesting two stale-while-revalidate caches serves a stale list a cycle longer. */
  @Memoize({ ttlInSeconds: minutesToSeconds(2) })
  async getGpuModels() {
    const response = await this.httpClient.get<ProviderConfigGpusType>("/gpus.json");
    return this.gpuFormattingService.mapProviderConfig(response.data);
  }

  /** Lists a model an online provider has even when every unit is taken, since that tells a model the network lacks from one that is only busy. */
  async findOfferedGpuModels(): Promise<OfferedGpuModel[]> {
    return await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GPUS,
      route: "record-unmet-gpu-screening",
      fromProviderInventory: () => this.findOfferedGpuModelsFromProviderInventory(),
      fromLegacy: () => this.findOfferedGpuModelsFromChain()
    });
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findOfferedGpuModelsFromProviderInventory(): Promise<OfferedGpuModel[]> {
    return toOfferedGpuModels(await this.providerInventoryGpuNodesService.getGpuList({}));
  }

  @Memoize({ ttlInSeconds: minutesToSeconds(5) })
  private async findOfferedGpuModelsFromChain(): Promise<OfferedGpuModel[]> {
    return toOfferedGpuModels(await this.gpuRepository.getGpuList({}));
  }

  async getGpuBreakdown(query: GpuBreakdownQuery) {
    return await this.providerInventoryDelegationService.read({
      flag: FeatureFlags.PROVIDER_INVENTORY_GPU_BREAKDOWN,
      route: "/v1/gpu-breakdown",
      fromProviderInventory: () => this.providerInventoryGraphDataService.getGpuBreakdown(query),
      fromLegacy: () => this.getLegacyGpuBreakdown(query)
    });
  }

  private readonly getLegacyGpuBreakdown = memoizeAsync((query: GpuBreakdownQuery) => this.gpuRepository.getGpuBreakdown(query), {
    cacheItemLimit: GPU_BREAKDOWN_CACHE_ENTRIES,
    ttl: minutesToSeconds(5) * 1000,
    getCacheKey: query => JSON.stringify([query.vendor, query.model, query.startDate, query.endDate]),
    name: "GpuService#getGpuBreakdown"
  });
}

function toOfferedGpuModels(gpuNodes: GpuNodeRow[]): OfferedGpuModel[] {
  const models = gpuNodes.flatMap(({ vendor, modelName }) => (vendor && modelName ? [{ vendor: vendor.toLowerCase(), model: modelName.toLowerCase() }] : []));

  return uniqBy(models, ({ vendor, model }) => `${vendor}/${model}`);
}
