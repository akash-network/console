import createError from "http-errors";
import { container } from "tsyringe";

import { ListGrantChangesParamsSchema, ListGrantChangesQuerySchema, ListGrantChangesResponseSchema } from "@src/http-schemas/grant-changes.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { GrantChangesService } from "@src/services/grant-changes/grant-changes.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const grantChangesRouter = new OpenApiHonoHandler();

const listGrantChangesRoute = createRoute({
  method: "get",
  path: "/v1/grants/{granter}/{grantee}/changes",
  operationId: "listGrantChanges",
  summary: "List the messages that changed a grant between a block and a transaction",
  tags: ["Grants"],
  request: {
    params: ListGrantChangesParamsSchema,
    query: ListGrantChangesQuerySchema
  },
  responses: {
    200: {
      description: "The grant's changes, oldest first: its grants and revokes, and the messages that drew on it or returned coins to it",
      content: {
        "application/json": {
          schema: ListGrantChangesResponseSchema
        }
      }
    },
    409: {
      description: "The event log does not reach the block of that transaction yet"
    }
  }
});

grantChangesRouter.openapi(listGrantChangesRoute, async function routeListGrantChanges(c) {
  const { granter, grantee } = c.req.valid("param");
  const { msgTypeUrl, afterHeight, beforeHeight, beforeTxIndex } = c.req.valid("query");
  const changes = await container
    .resolve(GrantChangesService)
    .list({ granter, grantee, msgTypeUrl, afterHeight, before: { height: beforeHeight, txIndex: beforeTxIndex } });
  if (!changes) {
    throw createError(409, "The event log does not reach that block yet");
  }
  return c.json({ data: changes }, 200);
});
