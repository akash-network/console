import { z } from "@hono/zod-openapi";

export const TransactionInvoiceParamsSchema = z.object({
  id: z.guid().openapi({ description: "ID of the card payment's transaction" })
});
