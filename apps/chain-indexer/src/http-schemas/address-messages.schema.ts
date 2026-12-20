import { z } from "@hono/zod-openapi";

import { ListedMessageSchema } from "@src/http-schemas/messages.schema";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export const ListAddressMessagesQuerySchema = z.object({
  type: z
    .string()
    .regex(/^\/[A-Za-z0-9_.]{1,200}$/, "Invalid message type url")
    .optional()
    .openapi({ description: "Only list messages of this type", example: "/cosmos.bank.v1beta1.MsgSend" }),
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

export const AddressMessageSchema = ListedMessageSchema.extend({
  txHash: z.string(),
  code: z.number().openapi({ description: "0 when the message's transaction succeeded" })
});

export const ListAddressMessagesResponseSchema = z.object({
  data: z.object({
    messages: z.array(AddressMessageSchema),
    nextCursor: z.string().nullable().openapi({
      description:
        "Pass as `before` to read older messages; null once the address's history is exhausted. A page reads a bounded slice of the history, so it can hold fewer messages than asked for, or none, while a cursor still follows"
    })
  })
});

export type ListAddressMessagesQuery = z.infer<typeof ListAddressMessagesQuerySchema>;
export type AddressMessage = z.infer<typeof AddressMessageSchema>;
export type ListAddressMessagesResponse = z.infer<typeof ListAddressMessagesResponseSchema>;
