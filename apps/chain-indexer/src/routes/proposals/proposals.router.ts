import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetProposalResponseSchema,
  ListProposalDepositsQuerySchema,
  ListProposalDepositsResponseSchema,
  ListProposalsQuerySchema,
  ListProposalsResponseSchema,
  ListProposalValidatorVotesResponseSchema,
  ListProposalVotesQuerySchema,
  ListProposalVotesResponseSchema,
  ProposalParamsSchema
} from "@src/http-schemas/proposals.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { ProposalQueryService } from "@src/services/proposal-query/proposal-query.service";
import { ProposalVotesService } from "@src/services/proposal-votes/proposal-votes.service";

export const proposalsRouter = new OpenApiHonoHandler();

const listProposalsRoute = createRoute({
  method: "get",
  path: "/v1/proposals",
  operationId: "listProposals",
  summary: "List governance proposals",
  tags: ["Governance"],
  request: {
    query: ListProposalsQuerySchema
  },
  responses: {
    200: {
      description: "A page of proposals, newest first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListProposalsResponseSchema
        }
      }
    }
  }
});

proposalsRouter.openapi(listProposalsRoute, async function routeListProposals(c) {
  return c.json({ data: await container.resolve(ProposalQueryService).list(c.req.valid("query")) }, 200);
});

const getProposalRoute = createRoute({
  method: "get",
  path: "/v1/proposals/{id}",
  operationId: "getProposal",
  summary: "Get a governance proposal with its tally and vote counts",
  tags: ["Governance"],
  request: {
    params: ProposalParamsSchema
  },
  responses: {
    200: {
      description: "The proposal with that id",
      content: {
        "application/json": {
          schema: GetProposalResponseSchema
        }
      }
    },
    404: {
      description: "No indexed proposal has that id"
    }
  }
});

proposalsRouter.openapi(getProposalRoute, async function routeGetProposal(c) {
  const { id } = c.req.valid("param");
  const proposal = await container.resolve(ProposalQueryService).getById(id);
  if (!proposal) {
    throw createError(404, "Proposal not found");
  }
  return c.json({ data: proposal }, 200);
});

const listProposalVotesRoute = createRoute({
  method: "get",
  path: "/v1/proposals/{id}/votes",
  operationId: "listProposalVotes",
  summary: "List the votes on a governance proposal",
  tags: ["Governance"],
  request: {
    params: ProposalParamsSchema,
    query: ListProposalVotesQuerySchema
  },
  responses: {
    200: {
      description: "A page of each voter's latest vote, most recent first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListProposalVotesResponseSchema
        }
      }
    },
    404: {
      description: "No indexed proposal has that id"
    }
  }
});

proposalsRouter.openapi(listProposalVotesRoute, async function routeListProposalVotes(c) {
  const { id } = c.req.valid("param");
  const votes = await container.resolve(ProposalVotesService).list(id, c.req.valid("query"));
  if (!votes) {
    throw createError(404, "Proposal not found");
  }
  return c.json({ data: votes }, 200);
});

const listProposalValidatorVotesRoute = createRoute({
  method: "get",
  path: "/v1/proposals/{id}/validator-votes",
  operationId: "listProposalValidatorVotes",
  summary: "List how each validator voted on a governance proposal",
  tags: ["Governance"],
  request: {
    params: ProposalParamsSchema
  },
  responses: {
    200: {
      description: "Every bonded validator and any other that voted, with its latest vote",
      content: {
        "application/json": {
          schema: ListProposalValidatorVotesResponseSchema
        }
      }
    },
    404: {
      description: "No indexed proposal has that id"
    }
  }
});

proposalsRouter.openapi(listProposalValidatorVotesRoute, async function routeListProposalValidatorVotes(c) {
  const votes = await container.resolve(ProposalVotesService).listByValidator(c.req.valid("param").id);
  if (!votes) {
    throw createError(404, "Proposal not found");
  }
  return c.json({ data: votes }, 200);
});

const listProposalDepositsRoute = createRoute({
  method: "get",
  path: "/v1/proposals/{id}/deposits",
  operationId: "listProposalDeposits",
  summary: "List the deposits on a governance proposal",
  tags: ["Governance"],
  request: {
    params: ProposalParamsSchema,
    query: ListProposalDepositsQuerySchema
  },
  responses: {
    200: {
      description: "A page of deposits, newest first, and the cursor of the next page",
      content: {
        "application/json": {
          schema: ListProposalDepositsResponseSchema
        }
      }
    },
    404: {
      description: "No indexed proposal has that id"
    }
  }
});

proposalsRouter.openapi(listProposalDepositsRoute, async function routeListProposalDeposits(c) {
  const { id } = c.req.valid("param");
  const deposits = await container.resolve(ProposalQueryService).listDeposits(id, c.req.valid("query"));
  if (!deposits) {
    throw createError(404, "Proposal not found");
  }
  return c.json({ data: deposits }, 200);
});
