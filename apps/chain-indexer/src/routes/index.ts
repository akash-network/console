import { accountsRouter } from "@src/routes/accounts/accounts.router";
import { addressBalanceLedgerRouter } from "@src/routes/address-balance-ledger/address-balance-ledger.router";
import { addressHoldingsRouter } from "@src/routes/address-holdings/address-holdings.router";
import { addressMarketplaceRouter } from "@src/routes/address-marketplace/address-marketplace.router";
import { addressMessagesRouter } from "@src/routes/address-messages/address-messages.router";
import { addressNamesRouter } from "@src/routes/address-names/address-names.router";
import { addressProposalVotesRouter } from "@src/routes/address-proposal-votes/address-proposal-votes.router";
import { addressTransactionsRouter } from "@src/routes/address-transactions/address-transactions.router";
import { blocksRouter } from "@src/routes/blocks/blocks.router";
import { deploymentBidsRouter } from "@src/routes/deployment-bids/deployment-bids.router";
import { deploymentDepositsRouter } from "@src/routes/deployment-deposits/deployment-deposits.router";
import { deploymentMessagesRouter } from "@src/routes/deployment-messages/deployment-messages.router";
import { gpuDeploymentBidsRouter } from "@src/routes/gpu-deployment-bids/gpu-deployment-bids.router";
import { gpuPricesRouter } from "@src/routes/gpu-prices/gpu-prices.router";
import { grantChangesRouter } from "@src/routes/grant-changes/grant-changes.router";
import { healthzRouter } from "@src/routes/healthz/healthz.router";
import { ibcChannelsRouter } from "@src/routes/ibc-channels/ibc-channels.router";
import { ibcTransfersRouter } from "@src/routes/ibc-transfers/ibc-transfers.router";
import { messagesRouter } from "@src/routes/messages/messages.router";
import { networkInfoRouter } from "@src/routes/network-info/network-info.router";
import { networkStatsRouter } from "@src/routes/network-stats/network-stats.router";
import { pricesRouter } from "@src/routes/prices/prices.router";
import { proposalsRouter } from "@src/routes/proposals/proposals.router";
import { providerLeaseRevenuesRouter } from "@src/routes/provider-lease-revenues/provider-lease-revenues.router";
import { providerLeasesRouter } from "@src/routes/provider-leases/provider-leases.router";
import { searchRouter } from "@src/routes/search/search.router";
import { statusRouter } from "@src/routes/status/status.router";
import { tokensRouter } from "@src/routes/tokens/tokens.router";
import { transactionFailureStatsRouter } from "@src/routes/transaction-failure-stats/transaction-failure-stats.router";
import { transactionStatsRouter } from "@src/routes/transaction-stats/transaction-stats.router";
import { transactionsRouter } from "@src/routes/transactions/transactions.router";
import { validatorUptimeRouter } from "@src/routes/validator-uptime/validator-uptime.router";
import { validatorsRouter } from "@src/routes/validators/validators.router";
import { walletFreezesRouter } from "@src/routes/wallet-freezes/wallet-freezes.router";

export {
  accountsRouter,
  addressBalanceLedgerRouter,
  addressHoldingsRouter,
  addressMarketplaceRouter,
  addressMessagesRouter,
  addressProposalVotesRouter,
  addressNamesRouter,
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
  validatorUptimeRouter,
  validatorsRouter,
  walletFreezesRouter
};

/** Every handler the app mounts, in mount order; the OpenAPI document is generated from the same list. */
export const apiHandlers = [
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
];
