import { z } from "@hono/zod-openapi";

import { isBech32 } from "@src/genesis/genesis-address";
import { ListAddressTransactionsParamsSchema } from "@src/http-schemas/address-transactions.schema";

/** A mistyped address is refused here, since the chain answers it with an error that would bench the node asked. */
export const ListAddressHoldingsParamsSchema = z.object({
  address: ListAddressTransactionsParamsSchema.shape.address.refine(isBech32, "Invalid akash address")
});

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

const CoinSchema = z.object({ denom: z.string(), amount: z.string() });

const AddressTokenSchema = z.object({
  denom: z.string(),
  total: z.string().openapi({ description: "The sum of the parts below" }),
  available: z.string().openapi({ description: "The balance the address can spend" }),
  vesting: z.string().openapi({ description: "The balance a vesting schedule still holds back; staked vesting tokens count as delegated" }),
  delegated: z.string(),
  unbonding: z.string(),
  rewards: z.string().openapi({ description: "Staking rewards a withdrawal would pay out, in whole units" }),
  commission: z.string().openapi({ description: "Validator commission a withdrawal would pay out, in whole units" })
});

const AddressVestingSchema = z.object({
  kind: z.enum(["continuous", "delayed", "periodic", "permanent"]),
  original: z.array(CoinSchema),
  unreleased: z.array(CoinSchema).openapi({ description: "What the schedule still holds back, whether it sits in the balance or is staked" }),
  startTime: z.string().nullable(),
  endTime: z.string().nullable().openapi({ description: "Null when the tokens never unlock" }),
  releases: z
    .array(z.object({ time: z.string(), coins: z.array(CoinSchema) }))
    .openapi({ description: "Every date tokens unlock on, oldest first; empty when they unlock block by block or never" })
});

const AddressAccountSchema = z.object({
  type: z.enum(["base", "module", "vesting", "other"]),
  moduleName: z.string().nullable(),
  vesting: AddressVestingSchema.nullable()
});

export const ListAddressHoldingsResponseSchema = z.object({
  data: z.object({
    height: z.number().openapi({ description: "The block every amount was read at" }),
    time: z.string(),
    account: AddressAccountSchema.nullable().openapi({ description: "Null when the chain has no account for the address" }),
    tokens: z.array(AddressTokenSchema).openapi({ description: "Each denom the address holds, by denom" }),
    delegations: z
      .array(z.object({ validator: StakedValidatorSchema, amount: z.string(), rewards: z.array(CoinSchema) }))
      .openapi({ description: "Largest first, in uakt" }),
    unbondings: z
      .array(z.object({ validator: StakedValidatorSchema, creationHeight: z.number(), completionTime: z.string(), amount: z.string() }))
      .openapi({ description: "Soonest release first, in uakt" })
  })
});

export type StakedValidator = z.infer<typeof StakedValidatorSchema>;
export type AddressToken = z.infer<typeof AddressTokenSchema>;
export type AddressVesting = z.infer<typeof AddressVestingSchema>;
export type AddressAccount = z.infer<typeof AddressAccountSchema>;
export type AddressHoldings = z.infer<typeof ListAddressHoldingsResponseSchema>["data"];
export type AddressBalance = z.infer<typeof AddressBalanceSchema>;
export type AddressDelegation = z.infer<typeof AddressDelegationSchema>;
export type AddressUnbonding = z.infer<typeof AddressUnbondingSchema>;
