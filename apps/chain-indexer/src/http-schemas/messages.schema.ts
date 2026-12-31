import { z } from "@hono/zod-openapi";

import { cursorPartsFitBigint } from "@src/http-schemas/account-id.schema";

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

export const MAX_MESSAGES_BLOCK_SPAN = 500_000;

export const ListMessagesQuerySchema = z
  .object({
    type: z
      .string()
      .regex(/^\/[A-Za-z0-9_.]{1,200}$/, "Invalid message type url")
      .openapi({ description: "The message type to list", example: "/cosmos.authz.v1beta1.MsgGrant" }),
    fromHeight: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "First block to list from, inclusive", example: 1234000 }),
    toHeight: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).openapi({ description: "Last block to list from, inclusive", example: 1634000 }),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
      description: "Messages to return",
      example: DEFAULT_LIMIT,
      default: DEFAULT_LIMIT,
      maximum: MAX_LIMIT
    }),
    after: z
      .string()
      .regex(/^\d{1,19}-\d{1,9}-\d{1,9}$/, "Invalid cursor")
      .refine(cursor => cursorPartsFitBigint(cursor, [0]), "Invalid cursor")
      .optional()
      .openapi({ description: "The `nextCursor` of the previous page", example: "1234567-0-1" })
  })
  .refine(query => query.fromHeight <= query.toHeight, { path: ["toHeight"], message: "toHeight must not be below fromHeight" })
  .refine(query => query.toHeight - query.fromHeight < MAX_MESSAGES_BLOCK_SPAN, {
    path: ["fromHeight"],
    message: `At most ${MAX_MESSAGES_BLOCK_SPAN} blocks from fromHeight to toHeight`
  });

export const ListedMessageSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  txIndex: z.number(),
  index: z.number(),
  type: z.string(),
  data: z.unknown().openapi({
    description:
      "The message in proto JSON form, or as stored (camelCase fields, enums as numbers) when the installed chain types cannot express it; null for a message whose body the indexer does not hold"
  })
});

export const ListMessagesResponseSchema = z.object({
  data: z.object({
    messages: z.array(ListedMessageSchema),
    nextCursor: z.string().nullable().openapi({ description: "Pass as `after` to read the messages that follow; null on the last page" })
  })
});

export type ListedMessage = z.infer<typeof ListedMessageSchema>;
export type ListMessagesResponse = z.infer<typeof ListMessagesResponseSchema>;
