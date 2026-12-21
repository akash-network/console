import { z } from "@hono/zod-openapi";

import { cursorPartsFitBigint } from "@src/http-schemas/account-id.schema";
import { WindowTimeSchema } from "@src/http-schemas/window-time.schema";

const MAX_OWNERS = 20;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

/** Bech32 account addresses on Akash: 38 characters for 20-byte keys, 58 for 32-byte module accounts. */
const AKASH_ADDRESS_PATTERN = /^akash1[02-9ac-hj-np-z]{38,58}$/;

export const ListDeploymentDepositsQuerySchema = z.object({
  owners: z
    .string()
    .transform(value => value.split(","))
    .pipe(z.array(z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address")).min(1).max(MAX_OWNERS))
    .openapi({ type: "string", description: "Deployment owners, comma separated", example: "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv" }),
  dseq: z
    .string()
    .regex(/^\d{1,20}$/, "Invalid dseq")
    .optional()
    .openapi({ description: "Only this deployment sequence", example: "1234567" }),
  from: WindowTimeSchema.openapi({ description: "Block time the window starts at, inclusive", example: "2026-12-01T00:00:00.000Z" }),
  to: WindowTimeSchema.openapi({ description: "Block time the window ends at, exclusive", example: "2026-12-02T00:00:00.000Z" }),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
    description: "Deposits to return",
    example: DEFAULT_LIMIT,
    default: DEFAULT_LIMIT,
    maximum: MAX_LIMIT
  }),
  after: z
    .string()
    .regex(/^\d{1,19}-\d{1,9}-\d{1,19}$/, "Invalid cursor")
    .refine(cursor => cursorPartsFitBigint(cursor, [0, 2]), "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-0-42" })
});

export const DeploymentDepositSchema = z.object({
  owner: z.string(),
  dseq: z.string(),
  kind: z.enum(["deployment_create", "top_up"]),
  height: z.number(),
  datetime: z.string(),
  txHash: z.string().nullable(),
  denom: z.string().openapi({ description: "The denom the deposit was made in, which for a deployment migrated to ACT is not its current denom" }),
  amount: z.string().openapi({
    description:
      "For a top-up the coins its message deposited; for a create its creation deposit plus later deposits no deposit message sent, such as through authz exec"
  }),
  microUsd: z
    .number()
    .openapi({ description: "The amount in millionths of a dollar: uakt at that day's AKT price, uact and uusdc at par, anything else at zero" })
});

export const ListDeploymentDepositsResponseSchema = z.object({
  data: z.object({
    deposits: z.array(DeploymentDepositSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `after` to read the deposits that follow; null on the last page" })
  })
});

export const DeploymentDepositsTipSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  rebuilding: z.boolean().openapi({ description: "True while the deposits are being rebuilt, so the tip is behind the newest block and will catch up" })
});

export const GetDeploymentDepositsTipResponseSchema = z.object({
  data: DeploymentDepositsTipSchema
});

export type ListDeploymentDepositsQuery = z.infer<typeof ListDeploymentDepositsQuerySchema>;
export type DeploymentDeposit = z.infer<typeof DeploymentDepositSchema>;
export type DeploymentDepositsTip = z.infer<typeof DeploymentDepositsTipSchema>;
export type ListDeploymentDepositsResponse = z.infer<typeof ListDeploymentDepositsResponseSchema>;
