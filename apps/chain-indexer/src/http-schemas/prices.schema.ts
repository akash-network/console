import { z } from "@hono/zod-openapi";

import { WindowDateSchema } from "@src/http-schemas/window-time.schema";

const DEFAULT_DENOM = "uakt";

export const ListPricesQuerySchema = z
  .object({
    denom: z
      .string()
      .regex(/^[a-z][a-z0-9/]{1,127}$/, "Invalid denom")
      .optional()
      .default(DEFAULT_DENOM)
      .openapi({ description: "The micro denom whose whole token is priced", example: DEFAULT_DENOM, default: DEFAULT_DENOM }),
    from: WindowDateSchema.optional().openapi({ description: "First UTC day to list, inclusive; the earliest kept when omitted", example: "2026-12-01" }),
    to: WindowDateSchema.optional().openapi({ description: "Last UTC day to list, inclusive; the latest kept when omitted", example: "2026-12-20" })
  })
  .refine(({ from, to }) => from === undefined || to === undefined || from <= to, { message: "`from` is after `to`", path: ["from"] });

export const DailyPriceSchema = z.object({
  date: z.string(),
  price: z.string().openapi({ description: "The day's close in dollars per whole token" })
});

export const ListPricesResponseSchema = z.object({
  data: z.object({
    denom: z.string(),
    prices: z.array(DailyPriceSchema).openapi({ description: "Oldest first; a day the price job has not recorded is missing" })
  })
});

export type ListPricesQuery = z.infer<typeof ListPricesQuerySchema>;
export type DailyPrice = z.infer<typeof DailyPriceSchema>;
