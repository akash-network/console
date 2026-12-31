import { z } from "@hono/zod-openapi";

const CoinSchema = z.object({
  denom: z.string(),
  amount: z.string()
});

const ModuleParamsSchema = z.record(z.string(), z.unknown());

export const GetNetworkInfoResponseSchema = z.object({
  data: z.object({
    height: z.number().openapi({ description: "Height every figure was queried at" }),
    time: z.string().openapi({ description: "Time of the block at that height" }),
    supply: z.array(CoinSchema).openapi({ description: "Total supply of every denom, in its base unit" }),
    bondDenom: z.string(),
    bonded: z.string().openapi({ description: "Tokens bonded to validators, in the bond denom" }),
    notBonded: z.string().openapi({ description: "Tokens delegated to unbonded or unbonding validators, in the bond denom" }),
    bondedRatio: z.string().nullable().openapi({ description: "Bonded tokens over the bond denom's total supply; null while that supply is zero" }),
    inflation: z.string().openapi({ description: "Current annual inflation rate of the mint module" }),
    annualProvisions: z.string().openapi({ description: "Tokens the mint module expects to mint over a year at the current rate" }),
    communityPool: z.array(CoinSchema).openapi({ description: "Community pool balance per denom, with 18 decimal places" }),
    params: z
      .object({
        staking: ModuleParamsSchema,
        slashing: ModuleParamsSchema,
        distribution: ModuleParamsSchema,
        mint: ModuleParamsSchema,
        gov: ModuleParamsSchema,
        bank: ModuleParamsSchema,
        consensus: ModuleParamsSchema,
        deployment: ModuleParamsSchema,
        market: ModuleParamsSchema,
        bme: ModuleParamsSchema,
        oracle: ModuleParamsSchema,
        hold: ModuleParamsSchema,
        sink: ModuleParamsSchema,
        wasm: ModuleParamsSchema
      })
      .partial()
      .openapi({
        description:
          "Each module's params in the chain's own JSON form (snake_case fields, durations like `1814400s`, decimals with 18 places); fields at their zero value are left out"
      }),
    software: z
      .object({
        chainId: z.string().openapi({ example: "akashnet-2" }),
        akash: z.string().openapi({ example: "2.4.1" }),
        cosmosSdk: z.string().openapi({ example: "0.53.9-akash.0" }),
        cometBft: z.string().openapi({ example: "0.38.26" })
      })
      .nullable()
      .openapi({ description: "What the queried node runs; null until the first snapshot that read it" })
  })
});

export type GetNetworkInfoResponse = z.infer<typeof GetNetworkInfoResponseSchema>;
