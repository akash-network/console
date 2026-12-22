import createError from "http-errors";
import { container } from "tsyringe";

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
import { ValidatorQueryService } from "@src/services/validator-query/validator-query.service";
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
