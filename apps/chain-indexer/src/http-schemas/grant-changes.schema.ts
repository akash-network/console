import { z } from "@hono/zod-openapi";

import { MAX_TX_INDEX } from "@src/http-schemas/account-id.schema";

/** A reconcile looks back from a write to the read before it, minutes apart; the cap keeps one request from decompressing the whole event log. */
export const MAX_GRANT_CHANGES_BLOCK_SPAN = 10_000;

/** Bech32 account addresses on Akash: 38 characters for 20-byte keys, 58 for 32-byte module accounts. */
const AKASH_ADDRESS_PATTERN = /^akash1[02-9ac-hj-np-z]{38,58}$/;

export const ListGrantChangesParamsSchema = z.object({
  granter: z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address").openapi({ example: "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv" }),
  grantee: z.string().regex(AKASH_ADDRESS_PATTERN, "Invalid akash address").openapi({ example: "akash1hst55aav7mfquv82npu8s7hyfye7sjtjec4qu4" })
});

export const ListGrantChangesQuerySchema = z
  .object({
    msgTypeUrl: z
      .string()
      .regex(/^\/[A-Za-z0-9_.]{1,200}$/, "Invalid message type url")
      .openapi({ description: "The message type the grant authorizes", example: "/akash.escrow.v1.MsgAccountDeposit" }),
    afterHeight: z.coerce
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .openapi({ description: "Changes in this block and before it are left out", example: 1234000 }),
    beforeHeight: z.coerce
      .number()
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER)
      .openapi({ description: "The block of the transaction the changes stop before", example: 1234100 }),
    beforeTxIndex: z.coerce.number().int().min(0).max(MAX_TX_INDEX).openapi({ description: "That transaction's position in its block", example: 0 })
  })
  .refine(query => query.beforeHeight - query.afterHeight <= MAX_GRANT_CHANGES_BLOCK_SPAN, {
    path: ["afterHeight"],
    message: `At most ${MAX_GRANT_CHANGES_BLOCK_SPAN} blocks between afterHeight and beforeHeight`
  });

export const GrantChangeSchema = z.object({
  height: z.number(),
  txIndex: z.number(),
  msgIndex: z.number(),
  type: z.string(),
  data: z.unknown().openapi({
    description:
      "The message in proto JSON form, or as stored (camelCase fields, enums as numbers) when the installed chain types cannot express it; null for a message whose body the indexer does not hold"
  }),
  spentByGranter: z.array(z.string()).openapi({ description: "The coins each of the message's bank events took from the granter" }),
  receivedByGranter: z.array(z.string()).openapi({ description: "The coins each of the message's bank events gave the granter" })
});

export const ListGrantChangesResponseSchema = z.object({
  data: z.array(GrantChangeSchema)
});

export type GrantChange = z.infer<typeof GrantChangeSchema>;
