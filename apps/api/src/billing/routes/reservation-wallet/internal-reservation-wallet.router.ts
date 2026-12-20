import { container } from "tsyringe";

import { ReservationWalletController } from "@src/billing/controllers/reservation-wallet/reservation-wallet.controller";
import {
  ReservationFundingListResponseSchema,
  ReservationFundingRequestSchema,
  ReservationFundingResponseSchema,
  ReservationWalletParamsSchema,
  ReservationWalletResponseSchema
} from "@src/billing/http-schemas/reservation-wallet.schema";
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

const createReservationFundingRoute = createRoute({
  method: "post",
  path: "/v1/reservations/{reservationId}/wallet/fundings",
  operationId: "createReservationFunding",
  summary: "Grants the reservation's wallet one billed month from the funding wallet, once per invoice",
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  middleware: [requireInternalToken],
  request: {
    params: ReservationWalletParamsSchema,
    body: { content: { "application/json": { schema: ReservationFundingRequestSchema } } }
  },
  responses: {
    200: {
      description: "The landed funding, the earlier one when the invoice was already funded",
      content: { "application/json": { schema: ReservationFundingResponseSchema } }
    },
    400: { description: "Invalid reservation id or body" },
    401: { description: "Missing or wrong internal token" },
    404: { description: "No reservation has this id" },
    409: { description: "The invoice funded another reservation, or another request is funding it" },
    502: { description: "The chain refused the grant" },
    503: { description: "An earlier grant of this invoice may still be landing" }
  }
});

internalReservationWalletRouter.openapi(createReservationFundingRoute, async function routeCreateReservationFunding(c) {
  return c.json(await container.resolve(ReservationWalletController).fund(c.req.valid("param").reservationId, c.req.valid("json")), 200);
});

const listReservationFundingsRoute = createRoute({
  method: "get",
  path: "/v1/reservations/{reservationId}/wallet/fundings",
  operationId: "listReservationFundings",
  summary: "The months granted to the reservation's wallet, newest first",
  security: SECURITY_NONE,
  hiddenInOpenApiDocs: true,
  middleware: [requireInternalToken],
  request: { params: ReservationWalletParamsSchema },
  responses: {
    200: { description: "The reservation's fundings", content: { "application/json": { schema: ReservationFundingListResponseSchema } } },
    400: { description: "Invalid reservation id" },
    401: { description: "Missing or wrong internal token" },
    404: { description: "No reservation has this id" }
  }
});

internalReservationWalletRouter.openapi(listReservationFundingsRoute, async function routeListReservationFundings(c) {
  return c.json(await container.resolve(ReservationWalletController).listFundings(c.req.valid("param").reservationId), 200);
});
