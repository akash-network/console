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
export type ProposalStatus = Proposal["status"];
export type ProposalKind = Proposal["kind"];
