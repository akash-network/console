import createError from "http-errors";
import { container } from "tsyringe";

import type { GetNetworkInfoResponse } from "@src/http-schemas/network-info.schema";
import { GetNetworkInfoResponseSchema } from "@src/http-schemas/network-info.schema";
import { createRoute } from "@src/lib/create-route/create-route";
import type { NetworkInfoSnapshot } from "@src/services/network-info/network-info.repository";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";
import { OpenApiHonoHandler } from "@src/services/open-api-hono-handler/open-api-hono-handler";

export const networkInfoRouter = new OpenApiHonoHandler();

const getNetworkInfoRoute = createRoute({
  method: "get",
  path: "/v1/network-info",
  // eslint-disable-next-line akash/operation-id-format
  operationId: "getNetworkInfo",
  summary: "Get the network's supply, staking pool, inflation, community pool, module params and software versions",
  tags: ["Network"],
  responses: {
    200: {
      description: "The latest snapshot the jobs role took of the chain's network-wide figures",
      content: {
        "application/json": {
          schema: GetNetworkInfoResponseSchema
        }
      }
    },
    404: {
      description: "The jobs role has not taken a snapshot yet"
    }
  }
});

networkInfoRouter.openapi(getNetworkInfoRoute, async function routeGetNetworkInfo(c) {
  const snapshot = await container.resolve(NetworkInfoRepository).findLatest();
  if (!snapshot) {
    throw createError(404, "Network info is not available yet");
  }
  return c.json({ data: toNetworkInfoResponse(snapshot) }, 200);
});

function toNetworkInfoResponse(snapshot: NetworkInfoSnapshot): GetNetworkInfoResponse["data"] {
  return {
    height: snapshot.height,
    time: snapshot.time.toISOString(),
    supply: snapshot.supply,
    bondDenom: snapshot.bondDenom,
    bonded: snapshot.bondedTokens,
    notBonded: snapshot.notBondedTokens,
    bondedRatio: snapshot.bondedRatio,
    inflation: snapshot.inflation,
    annualProvisions: snapshot.annualProvisions,
    communityPool: snapshot.communityPool,
    params: snapshot.params,
    software: snapshot.software
  };
}
