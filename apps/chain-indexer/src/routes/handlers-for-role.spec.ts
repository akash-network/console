import { describe, expect, it } from "vitest";

import {
  accountsRouter,
  addressBalanceLedgerRouter,
  addressHoldingsRouter,
  addressMarketplaceRouter,
  addressMessagesRouter,
  addressNamesRouter,
  addressProposalVotesRouter,
  addressTransactionsRouter,
  blocksRouter,
  deploymentBidsRouter,
  deploymentDepositsRouter,
  deploymentMessagesRouter,
  gpuDeploymentBidsRouter,
  gpuPricesRouter,
  grantChangesRouter,
  healthzRouter,
  ibcChannelsRouter,
  ibcTransfersRouter,
  messagesRouter,
  networkInfoRouter,
  networkStatsRouter,
  pricesRouter,
  proposalsRouter,
  providerLeaseRevenuesRouter,
  providerLeasesRouter,
  searchRouter,
  statusRouter,
  tokensRouter,
  transactionFailureStatsRouter,
  transactionsRouter,
  transactionStatsRouter,
  validatorsRouter,
  validatorUptimeRouter,
  walletFreezesRouter
} from "@src/routes";
import { handlersForRole } from "@src/routes/handlers-for-role";

describe(handlersForRole.name, () => {
  it("mounts the query routers on the api role only", () => {
    expect(handlersForRole("api")).toEqual([
      healthzRouter,
      statusRouter,
      blocksRouter,
      transactionFailureStatsRouter,
      transactionsRouter,
      transactionStatsRouter,
      messagesRouter,
      addressTransactionsRouter,
      deploymentMessagesRouter,
      deploymentDepositsRouter,
      gpuDeploymentBidsRouter,
      grantChangesRouter,
      providerLeaseRevenuesRouter,
      walletFreezesRouter,
      networkStatsRouter,
      networkInfoRouter,
      accountsRouter,
      tokensRouter,
      ibcChannelsRouter,
      ibcTransfersRouter,
      addressNamesRouter,
      addressMessagesRouter,
      addressHoldingsRouter,
      addressMarketplaceRouter,
      addressProposalVotesRouter,
      addressBalanceLedgerRouter,
      searchRouter,
      validatorsRouter,
      proposalsRouter,
      validatorUptimeRouter,
      deploymentBidsRouter,
      providerLeasesRouter,
      pricesRouter,
      gpuPricesRouter
    ]);
  });

  it.each(["sync", "backfill", "jobs"] as const)("serves only health and status on the %s role", role => {
    expect(handlersForRole(role)).toEqual([healthzRouter, statusRouter]);
  });
});
