import type { GpuType } from "@src/gpu/types/gpu.type";
import type { InventoryGpuDevice, InventoryGpuNode } from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";

export interface GpuNodeRow {
  hostUri: string;
  name: string;
  allocatable: number;
  allocated: number;
  modelId: string;
  vendor: string;
  modelName: string;
  interface: string;
  memorySize: string;
}

export interface GpuPricingRow extends GpuNodeRow {
  owner: string;
}

export interface GpuNodeFilter {
  providerAddress?: string;
  providerHostUri?: string;
  vendor?: string;
  model?: string;
  memorySize?: string;
}

/** The chain query left-joins devices, so it reports a GPU node without any with null device fields despite its row type. */
const UNREPORTED_DEVICE = { vendor: null, name: null, modelId: null, interface: null, memorySize: null } as unknown as InventoryGpuDevice;

export function fromInventoryGpuNodes(nodes: InventoryGpuNode[], filter: GpuNodeFilter): GpuNodeRow[] {
  return nodes.flatMap(node => {
    const device = isProviderMatching(node, filter) ? findMatchingDevice(node, filter) : undefined;

    return device ? [toGpuNodeRow(node, device)] : [];
  });
}

/** Prices by the owner the chain lists last for each host, since bids are matched to providers by owner. */
export function toGpuPricingRows(nodes: InventoryGpuNode[], newestOwnerByHostUri: Map<string, string>): GpuPricingRow[] {
  return nodes.flatMap(node => {
    const [device] = node.gpus;
    if (!device) return [];

    return [
      {
        ...toGpuNodeRow(node, device),
        owner: newestOwnerByHostUri.get(node.hostUri) ?? node.owner,
        allocated: Math.min(node.gpuAllocated, node.gpuAllocatable)
      }
    ];
  });
}

export function groupGpusForPricing(gpuNodes: GpuPricingRow[]): GpuType[] {
  const gpus: GpuType[] = [];

  for (const gpuNode of gpuNodes) {
    const nodeInfo = { owner: gpuNode.owner, hostUri: gpuNode.hostUri, allocated: gpuNode.allocated, allocatable: gpuNode.allocatable };

    const existingGpu = gpus.find(
      x => x.vendor === gpuNode.vendor && x.model === gpuNode.modelName && x.interface === gpuNode.interface && x.ram === gpuNode.memorySize
    );

    if (existingGpu) {
      existingGpu.allocatable += gpuNode.allocatable;
      existingGpu.allocated += gpuNode.allocated;

      const existingProvider = existingGpu.providers.find(p => p.hostUri === gpuNode.hostUri);
      if (!existingProvider) {
        existingGpu.providers.push(nodeInfo);
      } else {
        existingProvider.allocated += gpuNode.allocated;
        existingProvider.allocatable += gpuNode.allocatable;
      }

      existingGpu.availableProviders = existingGpu.providers.filter(p => p.allocated < p.allocatable);
    } else {
      gpus.push({
        vendor: gpuNode.vendor,
        model: gpuNode.modelName,
        ram: gpuNode.memorySize,
        interface: gpuNode.interface,
        allocatable: gpuNode.allocatable,
        allocated: gpuNode.allocated,
        providers: [nodeInfo],
        availableProviders: gpuNode.allocated < gpuNode.allocatable ? [nodeInfo] : []
      });
    }
  }

  return gpus;
}

function toGpuNodeRow(node: InventoryGpuNode, device: InventoryGpuDevice): GpuNodeRow {
  return {
    hostUri: node.hostUri,
    name: node.name,
    allocatable: node.gpuAllocatable,
    allocated: node.gpuAllocated,
    modelId: device.modelId,
    vendor: device.vendor,
    modelName: device.name,
    interface: device.interface,
    memorySize: device.memorySize
  };
}

function isProviderMatching(node: InventoryGpuNode, { providerAddress, providerHostUri }: GpuNodeFilter): boolean {
  return (providerAddress === undefined || node.owner === providerAddress) && (providerHostUri === undefined || node.hostUri === providerHostUri);
}

function findMatchingDevice(node: InventoryGpuNode, { vendor, model, memorySize }: GpuNodeFilter): InventoryGpuDevice | undefined {
  if (node.gpus.length === 0) {
    return vendor === undefined && model === undefined && memorySize === undefined ? UNREPORTED_DEVICE : undefined;
  }

  return node.gpus.find(
    device =>
      (vendor === undefined || device.vendor === vendor) &&
      (model === undefined || device.name === model) &&
      (memorySize === undefined || device.memorySize === memorySize)
  );
}
