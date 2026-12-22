import { z } from "@hono/zod-openapi";

const DEFAULT_DAYS = 365;
const MAX_DAYS = 10_000;

export const PowerHistoryQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(MAX_DAYS).optional().default(DEFAULT_DAYS).openapi({
    description: "How many days back to go; a long period is thinned out to at most 366 points",
    example: DEFAULT_DAYS,
    default: DEFAULT_DAYS,
    maximum: MAX_DAYS
  })
});

const HistoryStartSchema = z
  .string()
  .nullable()
  .openapi({ description: "The first day with a recorded voting power; null before anything is recorded", example: "2021-03-08" });

export const GetValidatorPowerHistoryResponseSchema = z.object({
  data: z.object({
    startsOn: HistoryStartSchema,
    points: z.array(
      z.object({
        day: z.string().openapi({ example: "2026-12-22" }),
        power: z.number().openapi({ description: "Voting power at the end of the day in whole AKT; zero while outside the active set" }),
        share: z.number().nullable().openapi({ description: "Part of the whole active set's power, from 0 to 1" })
      })
    )
  })
});

export const ListNetworkPowerHistoryResponseSchema = z.object({
  data: z.object({
    startsOn: HistoryStartSchema,
    points: z.array(
      z.object({
        day: z.string().openapi({ example: "2026-12-22" }),
        power: z.number().openapi({ description: "Voting power of the whole active set at the end of the day, in whole AKT" }),
        validators: z.number().openapi({ description: "Validators in the active set" }),
        top1: z.number().openapi({ description: "Part of the power the largest validator holds, from 0 to 1" }),
        top5: z.number(),
        top10: z.number(),
        validatorsToHalt: z
          .number()
          .openapi({ description: "The fewest validators that together hold more than a third of the power, enough to halt the chain" })
      })
    )
  })
});

export type ValidatorPowerHistory = z.infer<typeof GetValidatorPowerHistoryResponseSchema>["data"];
export type NetworkPowerHistory = z.infer<typeof ListNetworkPowerHistoryResponseSchema>["data"];
