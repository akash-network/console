import { z } from "@hono/zod-openapi";

const LeaseTotalSchema = z.object({
  hardware: z.enum(["gpu", "cpu"]).openapi({ description: "`gpu` when the leased resources include one" }),
  denom: z.string(),
  amount: z.string().openapi({ description: "What the leases cost so far, in whole units, each from its creation to its close or to the latest block" }),
  leases: z.number(),
  activeLeases: z.number(),
  amountPerBlock: z.string().openapi({ description: "What the active ones cost together with every block" })
});

const LeaseTotalsSchema = z.array(LeaseTotalSchema).openapi({ description: "One entry per hardware and denom, gpu first" });

export const ListAddressMarketplaceTotalsResponseSchema = z.object({
  data: z.object({
    deployments: z.object({
      total: z.number(),
      active: z.number().openapi({ description: "Open ones that did not lose all of their leases" })
    }),
    spending: LeaseTotalsSchema,
    provider: z
      .object({ hostUri: z.string(), isRegistered: z.boolean().openapi({ description: "False once the provider was deleted" }), earnings: LeaseTotalsSchema })
      .nullable()
      .openapi({ description: "Null for an address that never registered a provider" })
  })
});

export type LeaseTotal = z.infer<typeof LeaseTotalSchema>;
export type AddressMarketplaceTotals = z.infer<typeof ListAddressMarketplaceTotalsResponseSchema>["data"];
