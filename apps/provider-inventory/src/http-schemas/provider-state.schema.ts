import { z } from "@hono/zod-openapi";

import { CommaSeparatedAddressesSchema } from "./address-list.schema";

const quantity = (description: string) => z.number().int().nonnegative().openapi({ description });

const ResourceUsageSchema = z.object({
  active: quantity("Reserved by active leases"),
  pending: quantity("Reserved by leases that are not running yet"),
  available: quantity("Free on the provider's nodes or storage pools")
});

export const ProviderResourceStatsSchema = z
  .object({
    cpu: ResourceUsageSchema.openapi({ description: "In millicores" }),
    gpu: ResourceUsageSchema.openapi({ description: "In GPUs" }),
    memory: ResourceUsageSchema.openapi({ description: "In bytes" }),
    ephemeralStorage: ResourceUsageSchema.openapi({ description: "In bytes" }),
    persistentStorage: ResourceUsageSchema.openapi({ description: "In bytes, across every storage class" })
  })
  .openapi({ description: "Every quantity is clamped to [0, 2^53 - 1]" });

export const NodeGpuSchema = z.object({
  vendor: z.string().openapi({ example: "nvidia" }),
  name: z.string().openapi({ example: "h100" }),
  modelId: z.string().openapi({ example: "2330" }),
  interface: z.string().openapi({ example: "sxm5" }),
  memorySize: z.string().openapi({ example: "80Gi" })
});

const NodeCpuSchema = z.object({
  vendor: z.string().openapi({ example: "GenuineIntel" }),
  model: z.string().openapi({ example: "Intel(R) Xeon(R) Platinum 8480+" }),
  vcores: z.number().int().nonnegative().nullable().openapi({ description: "Null on inventory stored before the vcore count was kept", example: 112 }),
  arch: z.string().nullable().openapi({ description: "Null when the node's inventory operator does not report it", example: "amd64" })
});

const ProviderNodeSchema = z.object({
  name: z.string().openapi({ example: "node1" }),
  cpuAllocatable: quantity("Millicores"),
  cpuAllocated: quantity("Millicores"),
  memoryAllocatable: quantity("Bytes"),
  memoryAllocated: quantity("Bytes"),
  ephemeralStorageAllocatable: quantity("Bytes"),
  ephemeralStorageAllocated: quantity("Bytes"),
  gpuAllocatable: quantity("GPUs"),
  gpuAllocated: quantity("GPUs, as reported, which can exceed gpuAllocatable"),
  storageClasses: z.array(z.string()).openapi({ example: ["beta2"] }),
  capabilitiesStorageHDD: z.boolean().openapi({ description: "The node offers storage class beta1" }),
  capabilitiesStorageSSD: z.boolean().openapi({ description: "The node offers storage class beta2" }),
  capabilitiesStorageNVME: z.boolean().openapi({ description: "The node offers storage class beta3" }),
  gpus: z.array(NodeGpuSchema),
  cpus: z.array(NodeCpuSchema)
});

const nullableText = (example: string) => z.string().nullable().openapi({ example });

export const ProviderStateSchema = z.object({
  owner: z.string().openapi({ description: "Provider address", example: "akash1q7spv2cw06yszgfp4f9ed59lkka6ytn8g4tkjf" }),
  hostUri: z.string().openapi({ example: "https://provider.europlots.com:8443" }),
  isOnline: z.boolean().openapi({ description: "Whether the provider's inventory stream is currently connected" }),
  isOnlineSince: z.string().datetime().nullable().openapi({
    description: "When the current stream delivered its first message; null while offline and right after a restart until the stream reconnects"
  }),
  lastSeenAt: z.string().datetime().nullable().openapi({
    description: "The response time while the stream is connected and fresh, the start of the open outage once offline, and null when unknown or never seen"
  }),
  akashVersion: nullableText("0.6.4"),
  cosmosSdkVersion: nullableText("0.45.16"),
  ip: nullableText("203.0.113.10"),
  ipRegion: nullableText("Ontario"),
  ipRegionCode: nullableText("ON"),
  ipCountry: nullableText("Canada"),
  ipCountryCode: nullableText("CA"),
  ipLat: z.number().nullable().openapi({ example: 43.6532 }),
  ipLon: z.number().nullable().openapi({ example: -79.3832 }),
  leaseCount: z.number().int().nonnegative().nullable().openapi({ description: "Null until the provider streams a lease count" }),
  deploymentCount: z.number().int().nonnegative().nullable().openapi({ description: "Null until the provider streams a deployment count" }),
  stats: ProviderResourceStatsSchema,
  nodes: z.array(ProviderNodeSchema)
});
export type ProviderState = z.infer<typeof ProviderStateSchema>;

export const ProviderStatesRequestSchema = z.object({
  owners: CommaSeparatedAddressesSchema.optional().openapi({
    description: "Comma-separated provider addresses; every tracked provider when omitted",
    example: "akash1abc,akash1def",
    type: "string"
  })
});
export type ProviderStatesRequest = z.infer<typeof ProviderStatesRequestSchema>;

export const ProviderStatesResponseSchema = z.object({
  data: z.array(ProviderStateSchema)
});
export type ProviderStatesResponse = z.infer<typeof ProviderStatesResponseSchema>;
