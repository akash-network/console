import createError from "http-errors";
import { container } from "tsyringe";

import {
  GetValidatorPowerHistoryResponseSchema,
  ListNetworkPowerHistoryResponseSchema,
  PowerHistoryQuerySchema
} from "@src/http-schemas/validator-power-history.schema";
import {
  ListValidatorDelegatorsQuerySchema,
  ListValidatorDelegatorsResponseSchema,
  ListValidatorStakeChangesQuerySchema,
  ListValidatorStakeChangesResponseSchema,
  ListValidatorStakeFlowsQuerySchema,
  ListValidatorStakeFlowsResponseSchema
} from "@src/http-schemas/validator-stake.schema";
import { ListValidatorProposalVotesResponseSchema } from "@src/http-schemas/validator-voting-record.schema";
import {
  GetValidatorParamsSchema,
  GetValidatorResponseSchema,
  ListValidatorBlocksQuerySchema,
  ListValidatorBlocksResponseSchema,
  ListValidatorsQuerySchema,
  ListValidatorsResponseSchema
} from "@src/http-schemas/validators.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";
import { ValidatorBlocksService } from "@src/services/validator-blocks/validator-blocks.service";
import { ValidatorPowerHistoryService } from "@src/services/validator-power-history/validator-power-history.service";
import { ValidatorQueryService } from "@src/services/validator-query/validator-query.service";
import { ValidatorStakeService } from "@src/services/validator-stake/validator-stake.service";
import { ValidatorVotingRecordService } from "@src/services/validator-voting-record/validator-voting-record.service";

export const validatorsRouter = new OpenApiHonoHandler();

const listValidatorsRoute = createRoute({
  method: "get",
  path: "/v1/validators",
  operationId: "listValidators",
  summary: "List the validators as of the latest staking snapshot",
  tags: ["Validators"],
  request: {
    query: ListValidatorsQuerySchema
  },
  responses: {
    200: {
      description: "Every validator, or those with the requested bond status, most tokens first",
      content: {
        "application/json": {
          schema: ListValidatorsResponseSchema
        }
      }
    }
  }
});

validatorsRouter.openapi(listValidatorsRoute, async function routeListValidators(c) {
  const { status } = c.req.valid("query");
  return c.json({ data: await container.resolve(ValidatorQueryService).list(status) }, 200);
});

const getValidatorRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}",
  operationId: "getValidator",
  summary: "Get a validator with its delegator count and recently proposed blocks",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema
  },
  responses: {
    200: {
      description: "The validator with that operator address",
      content: {
        "application/json": {
          schema: GetValidatorResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(getValidatorRoute, async function routeGetValidator(c) {
  const { operatorAddress } = c.req.valid("param");
  const validator = await container.resolve(ValidatorQueryService).getByOperatorAddress(operatorAddress);
  if (!validator) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: validator }, 200);
});

const listValidatorBlocksRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/blocks",
  operationId: "listValidatorBlocks",
  summary: "List the blocks a validator proposed",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema,
    query: ListValidatorBlocksQuerySchema
  },
  responses: {
    200: {
      description: "The blocks the validator proposed, newest first",
      content: {
        "application/json": {
          schema: ListValidatorBlocksResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorBlocksRoute, async function routeListValidatorBlocks(c) {
  const blocks = await container.resolve(ValidatorBlocksService).list(c.req.valid("param").operatorAddress, c.req.valid("query"));
  if (!blocks) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: blocks }, 200);
});

const listValidatorDelegatorsRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/delegators",
  operationId: "listValidatorDelegators",
  summary: "List who delegates to a validator",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema,
    query: ListValidatorDelegatorsQuerySchema
  },
  responses: {
    200: {
      description: "The validator's delegators as of the latest staking snapshot, largest first",
      content: {
        "application/json": {
          schema: ListValidatorDelegatorsResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorDelegatorsRoute, async function routeListValidatorDelegators(c) {
  const delegators = await container.resolve(ValidatorStakeService).listDelegators(c.req.valid("param").operatorAddress, c.req.valid("query"));
  if (!delegators) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: delegators }, 200);
});

const listValidatorStakeChangesRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/stake-changes",
  operationId: "listValidatorStakeChanges",
  summary: "List the stake that came to a validator, left it or moved between it and another",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema,
    query: ListValidatorStakeChangesQuerySchema
  },
  responses: {
    200: {
      description: "The changes, newest first",
      content: {
        "application/json": {
          schema: ListValidatorStakeChangesResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorStakeChangesRoute, async function routeListValidatorStakeChanges(c) {
  const changes = await container.resolve(ValidatorStakeService).listChanges(c.req.valid("param").operatorAddress, c.req.valid("query"));
  if (!changes) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: changes }, 200);
});

const listValidatorStakeFlowsRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/stake-flows",
  operationId: "listValidatorStakeFlows",
  summary: "Add up the stake that came to a validator, left it and moved between it and each other one",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema,
    query: ListValidatorStakeFlowsQuerySchema
  },
  responses: {
    200: {
      description: "The totals over the last days, in uakt",
      content: {
        "application/json": {
          schema: ListValidatorStakeFlowsResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorStakeFlowsRoute, async function routeListValidatorStakeFlows(c) {
  const flows = await container.resolve(ValidatorStakeService).listFlows(c.req.valid("param").operatorAddress, c.req.valid("query").days);
  if (!flows) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: flows }, 200);
});

const listValidatorPowerHistoryRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/power-history",
  operationId: "listValidatorPowerHistory",
  summary: "Follow a validator's voting power over time",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema,
    query: PowerHistoryQuerySchema
  },
  responses: {
    200: {
      description: "The validator's voting power at the end of each day, oldest first",
      content: {
        "application/json": {
          schema: GetValidatorPowerHistoryResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorPowerHistoryRoute, async function routeListValidatorPowerHistory(c) {
  const history = await container.resolve(ValidatorPowerHistoryService).getByOperatorAddress(c.req.valid("param").operatorAddress, c.req.valid("query").days);
  if (!history) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: history }, 200);
});

const listPowerHistoryRoute = createRoute({
  method: "get",
  path: "/v1/validator-power-history",
  operationId: "listPowerHistory",
  summary: "Follow how the active set's voting power is spread over time",
  tags: ["Validators"],
  request: {
    query: PowerHistoryQuerySchema
  },
  responses: {
    200: {
      description: "The total voting power and the share of the largest validators at the end of each day, oldest first",
      content: {
        "application/json": {
          schema: ListNetworkPowerHistoryResponseSchema
        }
      }
    }
  }
});

validatorsRouter.openapi(listPowerHistoryRoute, async function routeListPowerHistory(c) {
  return c.json({ data: await container.resolve(ValidatorPowerHistoryService).listNetwork(c.req.valid("query").days) }, 200);
});

const listValidatorProposalVotesRoute = createRoute({
  method: "get",
  path: "/v1/validators/{operatorAddress}/proposal-votes",
  operationId: "listValidatorProposalVotes",
  summary: "List what a validator did with each governance proposal it could vote on",
  tags: ["Validators"],
  request: {
    params: GetValidatorParamsSchema
  },
  responses: {
    200: {
      description: "The validator's voting record and every proposal it could vote on, newest first",
      content: {
        "application/json": {
          schema: ListValidatorProposalVotesResponseSchema
        }
      }
    },
    404: {
      description: "No indexed validator has that operator address"
    }
  }
});

validatorsRouter.openapi(listValidatorProposalVotesRoute, async function routeListValidatorProposalVotes(c) {
  const votes = await container.resolve(ValidatorVotingRecordService).listProposals(c.req.valid("param").operatorAddress);
  if (!votes) {
    throw createError(404, "Validator not found");
  }
  return c.json({ data: votes }, 200);
});
