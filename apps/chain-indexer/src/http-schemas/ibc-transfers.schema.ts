import { z } from "@hono/zod-openapi";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_HISTORY_DAYS = 90;
const MAX_HISTORY_DAYS = 10_000;
const DEFAULT_RELAYER_DAYS = 30;
const MAX_RELAYER_DAYS = 90;
const MAX_CHANNEL = 2_147_483_647;

const DirectionSchema = z.enum(["in", "out"]);
const ChannelFilterSchema = z.coerce.number().int().min(0).max(MAX_CHANNEL).optional().openapi({
  description: "Only what moved over this channel, by its number on Akash",
  example: 9
});
const LimitSchema = z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT).openapi({
  example: DEFAULT_LIMIT,
  default: DEFAULT_LIMIT,
  maximum: MAX_LIMIT
});

export const ListIbcTransfersQuerySchema = z.object({
  channel: ChannelFilterSchema,
  direction: DirectionSchema.optional().openapi({ description: "Only transfers to Akash (`in`) or from it (`out`)" }),
  outcome: z
    .enum(["received", "refused", "timed_out", "waiting"])
    .optional()
    .openapi({ description: "Only transfers that ended this way, or those that left Akash and wait for their outcome" }),
  limit: LimitSchema,
  before: z
    .string()
    .regex(/^\d{1,15}-\d{1,9}-(in|out)-\d{1,9}-\d{1,15}$/, "Invalid cursor")
    .optional()
    .openapi({ description: "The `nextCursor` of the previous page: lists the transfers that follow it", example: "30078335-4-out-9-504029" })
});

export const IbcTransferSchema = z.object({
  direction: DirectionSchema,
  channel: z.number(),
  sequence: z.number().openapi({ description: "Number of the transfer in its direction of the channel" }),
  height: z.number().openapi({ description: "The block it left Akash in, or arrived in" }),
  datetime: z.string(),
  txHash: z.string(),
  denom: z.string().openapi({ description: "The token as Akash knows it" }),
  amount: z.string(),
  sender: z.string().openapi({ description: "For an arrival, what the other chain says, which can be any text" }),
  receiver: z.string().openapi({ description: "For a departure, what the sender asked for, which can be any text" }),
  outcome: z.enum(["received", "refused", "timed_out"]).nullable().openapi({ description: "Null while a departure waits for it" }),
  settledAt: z.string().nullable(),
  relayer: z.string().nullable().openapi({ description: "The account on Akash that paid to bring the transfer in, or its outcome back" })
});

export const ListIbcTransfersResponseSchema = z.object({
  data: z.array(IbcTransferSchema).openapi({ description: "Latest first" }),
  nextCursor: z.string().nullable().openapi({ description: "Pass as `before` to read the next page; null once no older transfer follows" })
});

export const ListIbcTransferDaysQuerySchema = z.object({
  channel: ChannelFilterSchema,
  days: z.coerce.number().int().min(1).max(MAX_HISTORY_DAYS).optional().default(DEFAULT_HISTORY_DAYS).openapi({
    description: "How many days back to go; a long period is folded into at most 366 points of several days each",
    example: DEFAULT_HISTORY_DAYS,
    default: DEFAULT_HISTORY_DAYS,
    maximum: MAX_HISTORY_DAYS
  })
});

export const ListIbcTransferDaysResponseSchema = z.object({
  data: z.object({
    startsOn: z.string().nullable().openapi({ description: "The first day of the chain; null before any day is closed", example: "2021-03-08" }),
    points: z
      .array(
        z.object({
          day: z.string().openapi({ description: "The last day the point covers", example: "2026-12-22" }),
          dayCount: z.number().openapi({ description: "How many days the point adds up; divide by it for a daily average" }),
          arrivals: z.number(),
          departures: z.number(),
          failed: z.number().openapi({ description: "Those of both that were refused or timed out" })
        })
      )
      .openapi({ description: "The closed UTC days, oldest first, quiet days included" })
  })
});

export const ListIbcRelayersQuerySchema = z.object({
  channel: ChannelFilterSchema,
  days: z.coerce.number().int().min(1).max(MAX_RELAYER_DAYS).optional().default(DEFAULT_RELAYER_DAYS).openapi({
    description: "Counts the transfers of this many days until now",
    example: DEFAULT_RELAYER_DAYS,
    default: DEFAULT_RELAYER_DAYS,
    maximum: MAX_RELAYER_DAYS
  }),
  limit: LimitSchema
});

export const ListIbcRelayersResponseSchema = z.object({
  data: z
    .array(
      z.object({
        address: z.string(),
        arrivals: z.number().openapi({ description: "Transfers it brought to Akash" }),
        departures: z.number().openapi({ description: "Transfers from Akash whose outcome it brought back" }),
        channels: z.array(z.number()),
        lastActiveAt: z.string()
      })
    )
    .openapi({ description: "The busiest first" })
});

export type ListIbcTransfersQuery = z.infer<typeof ListIbcTransfersQuerySchema>;
export type IbcTransferPage = z.infer<typeof ListIbcTransfersResponseSchema>;
export type IbcTransferHistory = z.infer<typeof ListIbcTransferDaysResponseSchema>["data"];
export type IbcRelayer = z.infer<typeof ListIbcRelayersResponseSchema>["data"][number];
