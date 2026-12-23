import createError from "http-errors";
import { container } from "tsyringe";

import { ListIbcChannelsResponseSchema } from "@src/http-schemas/ibc-channels.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { IbcChannelsService } from "@src/services/ibc-channels/ibc-channels.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const ibcChannelsRouter = new OpenApiHonoHandler();

const listIbcChannelsRoute = createRoute({
  method: "get",
  path: "/v1/ibc-channels",
  operationId: "listIbcChannels",
  summary: "List the channels to other chains with the tokens that moved over each in the last 1, 7 and 30 days",
  tags: ["IBC"],
  responses: {
    200: {
      description: "Every channel of the transfer module, also those that no longer work",
      content: {
        "application/json": {
          schema: ListIbcChannelsResponseSchema
        }
      }
    },
    404: {
      description: "The jobs role has not read the channels yet, or the chain has none"
    }
  }
});

ibcChannelsRouter.openapi(listIbcChannelsRoute, async function routeListIbcChannels(c) {
  const channels = await container.resolve(IbcChannelsService).list();
  if (!channels) {
    throw createError(404, "The channels are not available yet");
  }
  return c.json({ data: channels }, 200);
});
