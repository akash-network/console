import { container } from "tsyringe";

import { TeamReservationController } from "@src/billing/controllers/team-reservation/team-reservation.controller";
import { TeamReservationInvoicesResponseSchema, TeamReservationsResponseSchema } from "@src/billing/http-schemas/team-reservation.schema";
import { createRoute } from "@src/core/lib/create-route/create-route";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { OpenApiHonoHandler } from "@src/core/services/open-api-hono-handler/open-api-hono-handler";
import { SECURITY_BEARER_OR_API_KEY } from "@src/core/services/openapi-docs/openapi-security";

export const teamReservationRouter = new OpenApiHonoHandler();

const listReservationsRoute = createRoute({
  method: "get",
  path: "/v1/reservations",
  operationId: "listReservations",
  summary: "List the team's reservations",
  description: "The GPU reservations of the active team, earliest first: provider, GPUs, term and monthly fee. A personal account has none.",
  tags: ["Payment"],
  security: SECURITY_BEARER_OR_API_KEY,
  hiddenInOpenApiDocs: true,
  featureFlag: FeatureFlags.RESERVATIONS,
  responses: {
    200: { description: "The team's reservations", content: { "application/json": { schema: TeamReservationsResponseSchema } } },
    401: { description: "Unauthorized" },
    403: { description: "The caller cannot read the billing of this organization" }
  }
});

teamReservationRouter.openapi(listReservationsRoute, async function routeListReservations(c) {
  return c.json(await container.resolve(TeamReservationController).list(), 200);
});

const listReservationInvoicesRoute = createRoute({
  method: "get",
  path: "/v1/reservations/invoices",
  operationId: "listReservationInvoices",
  summary: "List the invoices of the team's reservations",
  description: "Invoices already sent to the team for its reservations, newest first, with Stripe's page to pay them. Months not yet billed don't show.",
  tags: ["Payment"],
  security: SECURITY_BEARER_OR_API_KEY,
  hiddenInOpenApiDocs: true,
  featureFlag: FeatureFlags.RESERVATIONS,
  responses: {
    200: { description: "The invoices", content: { "application/json": { schema: TeamReservationInvoicesResponseSchema } } },
    401: { description: "Unauthorized" },
    403: { description: "The caller cannot read the billing of this organization" }
  }
});

teamReservationRouter.openapi(listReservationInvoicesRoute, async function routeListReservationInvoices(c) {
  return c.json(await container.resolve(TeamReservationController).listInvoices(), 200);
});
