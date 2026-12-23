import { z } from "@hono/zod-openapi";

const IbcTrafficSchema = z.object({
  transfers: z.number().openapi({ description: "Transfers that started in the window, whatever became of them" }),
  arrived: z.number().openapi({ description: "Those of them that arrived so far" }),
  failed: z.number().openapi({ description: "Those of them that were refused or timed out, whose tokens went back" }),
  valueUsd: z.number().openapi({ description: "What those that arrived are worth at the current price of each token" }),
  withoutPrice: z.number().openapi({ description: "Those that arrived but are not in the value, since no market quotes their token" })
});

const IbcDirectionSchema = z.object({
  lastTransferAt: z.string().nullable(),
  day: IbcTrafficSchema,
  week: IbcTrafficSchema,
  month: IbcTrafficSchema
});

export const IbcChannelSchema = z.object({
  channel: z.number().openapi({ description: "Number of the channel on Akash", example: 9 }),
  state: z.enum(["opening", "open", "closed"]).openapi({ description: "Channels that nobody finished opening stay `opening` for good" }),
  chainId: z
    .string()
    .nullable()
    .openapi({ description: "What the other chain calls itself. Any chain can claim any id, so trust it only with a `chainName`", example: "osmosis-1" }),
  chainName: z.string().nullable().openapi({ description: "Null for a chain that was not proven to be the one it says", example: "Osmosis" }),
  counterpartyChannel: z.string().nullable().openapi({ description: "The channel's name on the other chain", example: "channel-1" }),
  client: z.string().openapi({ description: "The light client Akash follows the other chain with", example: "07-tendermint-18" }),
  clientStatus: z
    .enum(["active", "expired", "frozen", "unknown"])
    .nullable()
    .openapi({ description: "Nothing can move over a channel whose client is not active; null for a channel that is not open" }),
  waiting: z.number().openapi({ description: "Transfers that left Akash and have no outcome yet" }),
  arrivals: IbcDirectionSchema,
  departures: IbcDirectionSchema
});

export const ListIbcChannelsResponseSchema = z.object({
  data: z.object({
    checkedAt: z.string().openapi({ description: "When the state of the channels and their clients was last read" }),
    channels: z.array(IbcChannelSchema).openapi({ description: "By number" })
  })
});

export type IbcChannelList = z.infer<typeof ListIbcChannelsResponseSchema>["data"];
