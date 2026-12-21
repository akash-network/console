import { z } from "@hono/zod-openapi";

export const AddressBalanceSchema = z.object({
  denom: z.string(),
  amount: z.string()
});

export const ListAddressBalancesResponseSchema = z.object({
  data: z.object({
    balances: z.array(AddressBalanceSchema).openapi({ description: "The address's spendable balance in each denom it holds, by denom" })
  })
});

const StakedValidatorSchema = z.object({
  operatorAddress: z.string(),
  moniker: z.string().nullable(),
  status: z.enum(["bonded", "unbonding", "unbonded"]).nullable().openapi({ description: "Null until the first staking snapshot has seen the validator" }),
  jailed: z.boolean().nullable()
});

export const AddressDelegationSchema = z.object({
  validator: StakedValidatorSchema,
  shares: z.string(),
  amount: z
    .string()
    .nullable()
    .openapi({ description: "The stake the shares are worth at the validator's exchange rate, in uakt; null while the rate is unknown" })
});

export const ListAddressDelegationsResponseSchema = z.object({
  data: z.object({
    delegations: z.array(AddressDelegationSchema).openapi({ description: "The address's delegations as of the latest staking snapshot, largest first" })
  })
});

export const AddressUnbondingSchema = z.object({
  validator: StakedValidatorSchema,
  creationHeight: z.number(),
  completionTime: z.string(),
  initialBalance: z.string(),
  balance: z.string().openapi({ description: "What is left to release, in uakt, once a slash during the unbonding period is taken off" })
});

export const ListAddressUnbondingsResponseSchema = z.object({
  data: z.object({
    unbondings: z
      .array(AddressUnbondingSchema)
      .openapi({ description: "The address's unbonding entries as of the latest staking snapshot, soonest release first" })
  })
});

export type AddressBalance = z.infer<typeof AddressBalanceSchema>;
export type AddressDelegation = z.infer<typeof AddressDelegationSchema>;
export type AddressUnbonding = z.infer<typeof AddressUnbondingSchema>;
