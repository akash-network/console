import { z } from "@hono/zod-openapi";

const FrozenWalletsPeriodSchema = z.object({
  date: z.string(),
  walletCount: z.number(),
  ownerFrozenWalletCount: z.number(),
  upgradeFrozenWalletCount: z.number(),
  totalUakt: z.number(),
  liquidUakt: z.number(),
  stakedUakt: z.number(),
  unbondingUakt: z.number(),
  heldUakt: z.number()
});

export type FrozenWalletsPeriodData = z.infer<typeof FrozenWalletsPeriodSchema>;

export const FrozenWalletsDashboardDataResponseSchema = z.object({
  now: FrozenWalletsPeriodSchema.nullable(),
  compare: FrozenWalletsPeriodSchema.nullable()
});

export type FrozenWalletsDashboardDataResponse = z.infer<typeof FrozenWalletsDashboardDataResponseSchema>;
