export class QueryKeys {
  static getFinancialDataKey = () => ["MARKET_DATA"];
  static getDashboardDataKey = () => ["DASHBOARD_DATA"];
  static getBlocksKey = (limit: number) => ["BLOCKS", limit];
  static getTransactionsKey = (limit: number) => ["TRANSACTIONS", limit];
  static getAddressTransactionsKey = (address: string, skip: number, limit: number) => ["ADDRESS_TRANSACTIONS", address, skip, limit];
  static getAddressDeploymentsKey = (address: string, skip: number, limit: number, reverseSorting: boolean, filters: { [key: string]: string }) => [
    "ADDRESS_DEPLOYMENTS",
    address,
    skip,
    limit,
    reverseSorting,
    JSON.stringify(filters)
  ];
  static getValidatorsKey = () => ["VALIDATORS"];
  static getExplorerValidatorsKey = () => ["EXPLORER_VALIDATORS"];
  static getExplorerValidatorKey = (operatorAddress: string) => ["EXPLORER_VALIDATORS", operatorAddress];
  static getValidatorBlocksKey = (operatorAddress: string) => ["EXPLORER_VALIDATORS", operatorAddress, "BLOCKS"];
  static getValidatorProposalVotesKey = (operatorAddress: string) => ["EXPLORER_VALIDATORS", operatorAddress, "PROPOSAL_VOTES"];
  static getValidatorDelegatorsKey = (operatorAddress: string) => ["EXPLORER_VALIDATORS", operatorAddress, "DELEGATORS"];
  static getValidatorStakeFlowsKey = (operatorAddress: string, days: number) => ["EXPLORER_VALIDATORS", operatorAddress, "STAKE_FLOWS", days];
  static getValidatorStakeChangesKey = (operatorAddress: string, type: string | undefined) => ["EXPLORER_VALIDATORS", operatorAddress, "STAKE_CHANGES", type];
  static getValidatorPowerHistoryKey = (operatorAddress: string, days: number) => ["EXPLORER_VALIDATORS", operatorAddress, "POWER_HISTORY", days];
  static getPowerHistoryKey = (days: number) => ["VALIDATOR_POWER_HISTORY", days];
  static getAddressBalanceDaysKey = (address: string, denom: string, days: number) => ["EXPLORER_ADDRESSES", address, "BALANCE_DAYS", denom, days];
  static getAddressActivityKey = (address: string, query: object) => ["EXPLORER_ADDRESSES", address, "ACTIVITY", query];
  static getAddressMarketplaceTotalsKey = (address: string) => ["EXPLORER_ADDRESSES", address, "MARKETPLACE_TOTALS"];
  static getAddressProposalVotesKey = (address: string) => ["EXPLORER_ADDRESSES", address, "PROPOSAL_VOTES"];
  static getAddressHoldingsKey = (address: string) => ["EXPLORER_ADDRESSES", address, "HOLDINGS"];
  static getAccountsKey = () => ["EXPLORER_ACCOUNTS"];
  static getAccountDistributionKey = () => ["EXPLORER_ACCOUNTS", "DISTRIBUTION"];
  static getActiveAccountsKey = (days: number) => ["EXPLORER_ACTIVE_ACCOUNTS", days];
  static getNetworkInfoKey = () => ["EXPLORER_NETWORK_INFO"];
  static getTokensKey = () => ["EXPLORER_TOKENS"];
  static getTokenHoldersKey = (denom: string) => ["EXPLORER_TOKENS", denom, "HOLDERS"];
  static getChainRoutesKey = () => ["EXPLORER_CHAIN_ROUTES"];
  static getChainTransfersKey = (query: object) => ["EXPLORER_CHAIN_TRANSFERS", query];
  static getChainTransferDaysKey = (query: object) => ["EXPLORER_CHAIN_TRANSFER_DAYS", query];
  static getRelayersKey = (query: object) => ["EXPLORER_RELAYERS", query];
  static getAddressNamesKey = () => ["EXPLORER_ADDRESS_NAMES"];
  static getExplorerBlocksKey = (before: number | undefined) => ["EXPLORER_BLOCKS", "PAGE", before];
  static getBlockStatsKey = () => ["EXPLORER_BLOCKS", "STATS"];
  static getExplorerBlockKey = (height: number) => ["EXPLORER_BLOCKS", height];
  static getBlockSignaturesKey = (height: number) => ["EXPLORER_BLOCKS", height, "SIGNATURES"];
  static getExplorerTransactionsKey = (query: object) => ["EXPLORER_TRANSACTIONS", query];
  static getExplorerTransactionKey = (hash: string) => ["EXPLORER_TRANSACTION", hash];
  static getTransactionDaysKey = (days: number) => ["EXPLORER_TRANSACTION_DAYS", days];
  static getMessageTypesKey = (days: number) => ["EXPLORER_MESSAGE_TYPES", days];
  static getProposalsKey = (input: object) => ["PROPOSALS", input];
  static getProposalKey = (id: number) => ["PROPOSALS", id];
  static getProposalVotesKey = (id: number, option: string | undefined) => ["PROPOSALS", id, "VOTES", option];
  static getProposalValidatorVotesKey = (id: number) => ["PROPOSALS", id, "VALIDATOR_VOTES"];
  static getProposalDepositsKey = (id: number) => ["PROPOSALS", id, "DEPOSITS"];
  static getGraphKey = (snapshot: string) => ["GRAPH", snapshot];
  static getProviderGraphKey = (snapshot: string) => ["PROVIDER_GRAPH", snapshot];
  static getTemplateKey = (id: string) => ["SDL_TEMPLATES", id];
  static getUserTemplatesKey = (username: string) => ["USER_TEMPLATES", username];
  static getUserFavoriteTemplatesKey = (userId: string) => ["USER_FAVORITES_TEMPLATES", userId];
  static getGranterGrants = (address: string) => ["GRANTER_GRANTS", address];
  static getGranteeGrants = (address: string) => ["GRANTEE_GRANTS", address];
  static getAllowancesIssued = (address: string) => ["ALLOWANCES_ISSUED", address];
  static getAllowancesGranted = (address: string) => ["ALLOWANCES_GRANTED", address];

  // Deploy
  static getDeploymentListKey = (address: string) => ["DEPLOYMENT_LIST", address];
  static getDeploymentDetailKey = (address: string, dseq: string) => ["DEPLOYMENT_DETAIL", address, dseq];
  static getAllLeasesKey = (address: string) => ["ALL_LEASES", address];
  static getLeasesKey = (address: string, dseq: string) => ["LEASE_LIST", address, dseq];
  static getLeaseStatusKey = (dseq: string, gseq: number, oseq: number) => ["LEASE_STATUS", dseq, gseq, oseq];
  static getBidListKey = (address: string, dseq: string) => ["BID_LIST", address, dseq];
  static getProvidersKey = () => ["PROVIDERS"];
  static getProviderListKey = () => ["PROVIDER_LIST"];
  static getProviderRegionsKey = () => ["PROVIDER_REGIONS"];
  static getProviderDetailKey = (owner: string) => ["PROVIDERS", owner];
  static getDataNodeProvidersKey = () => ["DATA_NODE_PROVIDERS"];
  static getProviderStatusKey = (providerUri: string) => ["PROVIDER_STATUS", providerUri];
  static getNetworkCapacity = () => ["NETWORK_CAPACITY"];
  static getProviderActiveLeasesGraph = (providerAddress: string) => ["PROVIDER_ACTIVE_LEASES_GRAPH", providerAddress];
  static getAuditorsKey = () => ["AUDITORS"];
  static getBlockKey = (id: string) => ["BLOCK", id];
  static getBalancesKey = (address: string) => ["BALANCES", address];
  static getTemplatesKey = () => ["TEMPLATES"];
  static getProviderAttributesSchema = () => ["PROVIDER_ATTRIBUTES_SCHEMA"];
  static getBmeDashboardDataKey = () => ["BME_DASHBOARD_DATA"];
  static getBmeStatusHistoryKey = () => ["BME_STATUS_HISTORY"];
  static getSinkDashboardDataKey = () => ["SINK_DASHBOARD_DATA"];
  static getSinkTransfersKey = (sort: string, limit: number) => ["SINK_TRANSFERS", sort, limit];
  static getSinkUnbondingsKey = () => ["SINK_UNBONDINGS"];
  static getFrozenWalletsDashboardDataKey = () => ["FROZEN_WALLETS_DASHBOARD_DATA"];
  static getGpuPricesKey = () => ["GPU_PRICES"];
}
