import { z } from "@hono/zod-openapi";

import { cursorPartsFitBigint } from "@src/http-schemas/account-id.schema";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

export const ListGpuDeploymentBidsQuerySchema = z.object({
  minHeight: z.coerce
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .openapi({ description: "Deployments created before this block, and bids placed before it, are left out", example: 1234000 }),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Deployments to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  after: z
    .string()
    .regex(/^\d{1,19}-\d{1,19}$/, "Invalid cursor")
    .refine(cursor => cursorPartsFitBigint(cursor, [0, 1]), "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-42" })
});

export const GpuDeploymentBidSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  txHash: z.string(),
  type: z.string(),
  data: z.unknown().openapi({
    description: "The bid message in proto JSON form, or as stored (camelCase fields, enums as numbers) when the installed chain types cannot express it"
  })
});

export const GpuDeploymentSchema = z.object({
  owner: z.string(),
  dseq: z.string(),
  createdHeight: z.number(),
  bids: z.array(GpuDeploymentBidSchema).openapi({ description: "The bids providers placed on the deployment's orders, oldest first" })
});

export const ListGpuDeploymentBidsResponseSchema = z.object({
  data: z.object({
    deployments: z.array(GpuDeploymentSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `after` to read the deployments that follow; null on the last page" })
  })
});

export type GpuDeployment = z.infer<typeof GpuDeploymentSchema>;
export type ListGpuDeploymentBidsResponse = z.infer<typeof ListGpuDeploymentBidsResponseSchema>;
