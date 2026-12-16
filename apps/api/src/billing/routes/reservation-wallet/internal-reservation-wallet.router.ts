import { container } from "tsyringe";

import { ReservationWalletController } from "@src/billing/controllers/reservation-wallet/reservation-wallet.controller";
import { ReservationWalletParamsSchema, ReservationWalletResponseSchema } from "@src/billing/http-schemas/reservation-wallet.schema";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_NONE } from "@src/core/services/openapi-docs/openapi-security";
import { requireInternalToken } from "@src/middlewares/internal-token/internal-token.middleware";

export const internalReservationWalletRouter = new OpenApiHonoHandler();

const createReservationWalletRoute = createRoute({
  method: "post",
  path: "/v1/reservations/{reservationId}/wallet",
  operationId: "createReservationWallet",
  summary: "The wallet of a reservation, created under its organization the first time it is asked for, with no grant and no funds",
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  middleware: [requireInternalToken],
  request: { params: ReservationWalletParamsSchema },
  responses: {
    200: { description: "The reservation's wallet", content: { "application/json": { schema: ReservationWalletResponseSchema } } },
    400: { description: "Invalid reservation id" },
    401: { description: "Missing or wrong internal token" },
    404: { description: "No reservation has this id" }
  }
});

internalReservationWalletRouter.openapi(createReservationWalletRoute, async function routeCreateReservationWallet(c) {
  return c.json(await container.resolve(ReservationWalletController).ensure(c.req.valid("param").reservationId), 200);
});
