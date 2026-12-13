import { container } from "tsyringe";

import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { FrozenWalletsDashboardDataController } from "@src/dashboard/controllers/frozen-wallets-dashboard-data/frozen-wallets-dashboard-data.controller";
import { FrozenWalletsDashboardDataResponseSchema } from "@src/dashboard/http-schemas/frozen-wallets-dashboard-data/frozen-wallets-dashboard-data.schema";

export const frozenWalletsDashboardDataRouter = new OpenApiHonoHandler();

const route = createRoute({
  method: "get",
  path: "/v1/frozen-wallets/dashboard-data",
  summary: "Get the number of wallets frozen through the hold module and the AKT they own",
  tags: ["Analytics"],
  security: SECURITY_NONE,
  cache: { maxAge: 60, staleWhileRevalidate: 120 },
  responses: {
    200: {
      description: "Returns the latest frozen wallet figures and those of the day before, each null until a snapshot exists for it",
      content: {
        "application/json": {
          schema: FrozenWalletsDashboardDataResponseSchema
        }
      }
    }
  }
});

frozenWalletsDashboardDataRouter.openapi(route, async function routeFrozenWalletsDashboardData(c) {
  const response = await container.resolve(FrozenWalletsDashboardDataController).getDashboardData();
  return c.json(response);
});
