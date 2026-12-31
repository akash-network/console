import type { NetworkId } from "@akashnetwork/chain-sdk/web";
import { operations, type paths } from "@akashnetwork/console-api-types/chain-indexer";
import { createApi } from "@akashnetwork/openapi-sdk";

import { browserApiUrlService } from "@/services/api-url/browser-api-url.service";
import { networkStore } from "@/store/network.store";

/** Reads chain-indexer through console-api, which answers under `/explorer` with chain-indexer's own paths and shapes. */
export function createExplorerApi(network: NetworkId = networkStore.selectedNetworkId) {
  return createApi<paths, typeof operations>(operations, { baseUrl: `${browserApiUrlService.getBaseApiUrlFor(network)}/explorer` }).v1;
}

type ExplorerApi = ReturnType<typeof createExplorerApi>;

export type ProposalPage = Awaited<ReturnType<ExplorerApi["listProposals"]>>["data"];
export type Proposal = ProposalPage["proposals"][number];
export type ProposalDetail = Awaited<ReturnType<ExplorerApi["getProposal"]>>["data"];
export type ProposalVote = Awaited<ReturnType<ExplorerApi["listProposalVotes"]>>["data"]["votes"][number];
export type ValidatorVote = Awaited<ReturnType<ExplorerApi["listProposalValidatorVotes"]>>["data"][number];
export type Validator = Awaited<ReturnType<ExplorerApi["listValidators"]>>["data"][number];
export type ValidatorDetail = Awaited<ReturnType<ExplorerApi["getValidator"]>>["data"];
export type ValidatorProposalVotes = Awaited<ReturnType<ExplorerApi["listValidatorProposalVotes"]>>["data"];
export type ValidatorDelegators = Awaited<ReturnType<ExplorerApi["listValidatorDelegators"]>>["data"];
export type ValidatorStakeFlows = Awaited<ReturnType<ExplorerApi["listValidatorStakeFlows"]>>["data"];
export type StakeChangePage = Awaited<ReturnType<ExplorerApi["listValidatorStakeChanges"]>>["data"];
export type StakeChange = StakeChangePage["changes"][number];
export type StakeChangeFilter = NonNullable<Parameters<ExplorerApi["listValidatorStakeChanges"]>[0]["type"]>;
export type ValidatorPowerPoint = Awaited<ReturnType<ExplorerApi["listValidatorPowerHistory"]>>["data"]["points"][number];
export type NetworkPowerPoint = Awaited<ReturnType<ExplorerApi["listPowerHistory"]>>["data"]["points"][number];
export type BalanceChange = Awaited<ReturnType<ExplorerApi["listAddressBalanceHistory"]>>["data"]["changes"][number];
export type BalanceChangeReason = BalanceChange["reason"];
export type BalanceChangeDirection = NonNullable<Parameters<ExplorerApi["listAddressBalanceHistory"]>[0]["direction"]>;
export type AddressMarketplaceTotals = Awaited<ReturnType<ExplorerApi["listAddressMarketplaceTotals"]>>["data"];
export type LeaseTotal = AddressMarketplaceTotals["spending"][number];
export type AddressProposalVote = Awaited<ReturnType<ExplorerApi["listAddressProposalVotes"]>>["data"][number];
export type AddressHoldings = Awaited<ReturnType<ExplorerApi["listAddressHoldings"]>>["data"];
export type RankedAccount = Awaited<ReturnType<ExplorerApi["listAccounts"]>>["data"]["accounts"][number];
export type AccountDistribution = Awaited<ReturnType<ExplorerApi["getAccountDistribution"]>>["data"];
export type ActiveAccountsPoint = Awaited<ReturnType<ExplorerApi["listActiveAccounts"]>>["data"]["points"][number];
export type AddressName = Awaited<ReturnType<ExplorerApi["listAddressNames"]>>["data"][number];
export type AddressToken = AddressHoldings["tokens"][number];
export type AddressVesting = NonNullable<NonNullable<AddressHoldings["account"]>["vesting"]>;
export type BlockSignature = ValidatorDetail["recentBlocks"]["signatures"][number];
export type ExplorerBlock = Awaited<ReturnType<ExplorerApi["getBlock"]>>["data"];
export type ListedBlock = Awaited<ReturnType<ExplorerApi["listBlocks"]>>["data"][number];
export type BlockStats = Awaited<ReturnType<ExplorerApi["getBlockStats"]>>["data"];
export type BlockSignatureList = Awaited<ReturnType<ExplorerApi["getBlockSignatures"]>>["data"];
export type BlockSigner = BlockSignatureList["signed"][number];
export type ExplorerTransaction = Awaited<ReturnType<ExplorerApi["listTransactions"]>>["data"][number];
export type ExplorerTransactionDetail = Awaited<ReturnType<ExplorerApi["getTransaction"]>>["data"];
export type TransactionDaysPoint = Awaited<ReturnType<ExplorerApi["listTransactionDays"]>>["data"]["points"][number];
export type MessageTypeCount = Awaited<ReturnType<ExplorerApi["listMessageTypes"]>>["data"][number];
export type NetworkInfo = Awaited<ReturnType<ExplorerApi["getNetworkInfo"]>>["data"];
export type TokenList = Awaited<ReturnType<ExplorerApi["listTokens"]>>["data"];
export type Token = TokenList["tokens"][number];
export type TokenHolder = Awaited<ReturnType<ExplorerApi["listTokenHolders"]>>["data"][number];
export type ChainRoute = Awaited<ReturnType<ExplorerApi["listIbcChannels"]>>["data"]["channels"][number];
export type RouteTraffic = ChainRoute["arrivals"]["month"];
export type ChainTransfer = Awaited<ReturnType<ExplorerApi["listIbcTransfers"]>>["data"][number];
export type ChainTransferDaysPoint = Awaited<ReturnType<ExplorerApi["listIbcTransferDays"]>>["data"]["points"][number];
export type Relayer = Awaited<ReturnType<ExplorerApi["listIbcRelayers"]>>["data"][number];
export type VoteOption = ProposalVote["options"][number]["option"];
export type ProposalStatus = Proposal["status"];
export type ProposalKind = Proposal["kind"];
