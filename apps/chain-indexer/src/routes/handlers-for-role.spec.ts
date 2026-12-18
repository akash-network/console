import { describe, expect, it } from "vitest";

import {
  addressTransactionsRouter,
  blocksRouter,
  deploymentDepositsRouter,
  deploymentMessagesRouter,
  gpuDeploymentBidsRouter,
  grantChangesRouter,
  healthzRouter,
  messagesRouter,
  networkStatsRouter,
  providerLeaseRevenuesRouter,
  statusRouter,
  transactionsRouter,
  walletFreezesRouter
} from "@src/routes";
import { handlersForRole } from "@src/routes/handlers-for-role";

describe(handlersForRole.name, () => {
  it("mounts the query routers on the api role only", () => {
    expect(handlersForRole("api")).toEqual([
      healthzRouter,
      statusRouter,
      blocksRouter,
      transactionsRouter,
      messagesRouter,
      addressTransactionsRouter,
      deploymentMessagesRouter,
      deploymentDepositsRouter,
      gpuDeploymentBidsRouter,
      grantChangesRouter,
      providerLeaseRevenuesRouter,
      walletFreezesRouter,
      networkStatsRouter
    ]);
  });

  it.each(["sync", "backfill", "jobs"] as const)("serves only health and status on the %s role", role => {
    expect(handlersForRole(role)).toEqual([healthzRouter, statusRouter]);
  });
});
