import { z } from "@hono/zod-openapi";

import { CommaSeparatedAddressesSchema } from "./address-list.schema";
import { GraceMinutesSchema } from "./grace-minutes.schema";
import { NodeGpuSchema } from "./provider-state.schema";

export const GpuNodesRequestSchema = z.object({
  signedBy: CommaSeparatedAddressesSchema.optional().openapi({
    description: "Comma-separated auditor addresses; only providers audited by at least one of them when given",
    example: "akash1auditor",
    type: "string"
  }),
  graceMinutes: GraceMinutesSchema
});
export type GpuNodesRequest = z.infer<typeof GpuNodesRequestSchema>;

const GpuNodeSchema = z.object({
  owner: z.string().openapi({ description: "Address of the provider owning the node", example: "akash1abc" }),
  hostUri: z.string().openapi({ example: "https://provider.europlots.com:8443" }),
  name: z.string().openapi({ description: "Node name", example: "node1" }),
  gpuAllocatable: z.number().int().positive().openapi({ example: 8 }),
  gpuAllocated: z.number().int().nonnegative().openapi({ description: "As reported, which can exceed gpuAllocatable", example: 3 }),
  gpus: z.array(NodeGpuSchema).openapi({ description: "Devices the node reports, possibly empty" })
});

export const GpuNodesResponseSchema = z.object({
  data: z
    .array(GpuNodeSchema)
    .openapi({ description: "Nodes with allocatable GPUs on online providers with a fresh stream, plus those within graceMinutes, one provider per host URI" })
});
export type GpuNodesResponse = z.infer<typeof GpuNodesResponseSchema>;
