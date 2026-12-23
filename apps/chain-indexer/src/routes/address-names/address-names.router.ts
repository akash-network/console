import { container } from "tsyringe";

import { ListAddressNamesResponseSchema } from "@src/http-schemas/address-names.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { AddressNamesService } from "@src/services/address-names/address-names.service";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const addressNamesRouter = new OpenApiHonoHandler();

const listAddressNamesRoute = createRoute({
  method: "get",
  path: "/v1/address-names",
  operationId: "listAddressNames",
  summary: "List the addresses whose owner is known, with their names",
  tags: ["Addresses"],
  responses: {
    200: {
      description: "The chain's own accounts, the validators', and those a public page names",
      content: {
        "application/json": {
          schema: ListAddressNamesResponseSchema
        }
      }
    }
  }
});

addressNamesRouter.openapi(listAddressNamesRoute, async function routeListAddressNames(c) {
  return c.json({ data: await container.resolve(AddressNamesService).list() }, 200);
});
