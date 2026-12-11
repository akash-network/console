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

export const DeploymentMessageSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  txHash: z.string(),
  txIndex: z.number(),
  index: z.number().openapi({ description: "Position of the message in its transaction" }),
  type: z.string()
});

export const ListDeploymentMessagesResponseSchema = z.object({
  data: z.array(DeploymentMessageSchema)
});

export type DeploymentMessage = z.infer<typeof DeploymentMessageSchema>;
