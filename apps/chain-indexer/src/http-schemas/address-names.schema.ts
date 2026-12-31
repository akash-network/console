import { z } from "@hono/zod-openapi";

const AddressNameSchema = z.object({
  address: z.string(),
  name: z.string(),
  kind: z.enum(["module", "ibc_escrow", "validator", "exchange", "community"]).openapi({
    description: "`module` and `ibc_escrow` accounts belong to the chain itself, and `validator` is a validator's own account"
  }),
  source: z.string().nullable().openapi({ description: "The public page that names the owner; null for a name taken from the chain itself" })
});

export const ListAddressNamesResponseSchema = z.object({
  data: z.array(AddressNameSchema).openapi({ description: "One name per address, only for addresses the chain has seen" })
});

export type AddressName = z.infer<typeof AddressNameSchema>;
