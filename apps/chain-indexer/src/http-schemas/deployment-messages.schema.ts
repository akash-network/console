import { z } from "@hono/zod-openapi";

/** Bech32 account addresses on Akash: 38 characters for 20-byte keys, 58 for 32-byte module accounts. */
const AKASH_ADDRESS_PATTERN = /^akash1[02-9ac-hj-np-z]{38,58}$/;

export const ListDeploymentMessagesParamsSchema = z.object({
  owner: z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address").openapi({
    description: "Deployment owner",
    example: "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv"
  }),
  dseq: z
    .string()
    .regex(/^\d{1,20}$/, "Invalid dseq")
    .openapi({ description: "Deployment sequence", example: "1234567" })
});

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 100;

export const ListDeploymentMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Messages to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,9}-\d{1,9}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-0-1" })
});

export const DeploymentMessageSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  txHash: z.string(),
  txIndex: z.number(),
  index: z.number().openapi({ description: "Position of the message in its transaction" }),
  type: z.string()
});

export const ListDeploymentMessagesResponseSchema = z.object({
  data: z.object({
    messages: z.array(DeploymentMessageSchema),
    nextCursor: z.string().nullable().openapi({
      description:
        "Pass as `before` to read older messages; null once the deployment's history is exhausted. A page reads a bounded slice of the history, so it can hold fewer messages than asked for, or none, while a cursor still follows"
    })
  })
});

export type ListDeploymentMessagesQuery = z.infer<typeof ListDeploymentMessagesQuerySchema>;
export type DeploymentMessage = z.infer<typeof DeploymentMessageSchema>;
export type ListDeploymentMessagesResponse = z.infer<typeof ListDeploymentMessagesResponseSchema>;
