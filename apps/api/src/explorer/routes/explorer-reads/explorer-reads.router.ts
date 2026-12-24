import { operations } from "@akashnetwork/console-api-types/chain-indexer";
import type { LoggerService } from "@akashnetwork/logging";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { ApiError, type Operation } from "@akashnetwork/openapi-sdk";
import { Hono } from "hono";
import createError from "http-errors";
import { container } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";
import type { AppContext, AppEnv } from "@src/core/types/app-context";
import { cacheControlMiddleware } from "@src/middlewares/cacheControlMiddleware/cacheControlMiddleware";

type ReadName = keyof typeof operations.v1;
type Read = (input: Record<string, string>, options: { signal: AbortSignal }) => Promise<unknown>;

const EXPLORER_READS = [
  "listBlocks",
  "getBlock",
  "getBlockSignatures",
  "getBlockStats",
  "listTransactions",
  "getTransaction",
  "listTransactionDays",
  "listMessageTypes",
  "listAccounts",
  "getAccountDistribution",
  "listActiveAccounts",
  "listAddressNames",
  "getNetworkInfo",
  "listTokens",
  "listTokenHolders",
  "listIbcChannels",
  "listIbcTransfers",
  "listIbcTransferDays",
  "listIbcRelayers",
  "listAddressBalanceDays",
  "listAddressBalanceHistory",
  "listAddressHoldings",
  "listAddressMarketplaceTotals",
  "listAddressProposalVotes",
  "listProposals",
  "getProposal",
  "listProposalVotes",
  "listProposalValidatorVotes",
  "listProposalDeposits",
  "listValidators",
  "getValidator",
  "listValidatorBlocks",
  "listValidatorProposalVotes",
  "listValidatorDelegators",
  "listValidatorStakeChanges",
  "listValidatorStakeFlows",
  "listValidatorPowerHistory",
  "listPowerHistory"
] as const satisfies readonly ReadName[];

/** Shorter than a block, so a page that polls sees every new block while a busy page still costs the indexer one read. */
const EXPLORER_CACHE = { maxAge: 5, staleWhileRevalidate: 30 };

export interface ExplorerReadsDependencies {
  api: ChainIndexerApiClient;
  config: ChainIndexerConfig;
  logger: LoggerService;
}

/** Serves chain-indexer's reads to the block explorer under `/explorer`, in chain-indexer's own paths and shapes so its generated client works against both. */
export function createExplorerReadsRouter(resolveDependencies: () => ExplorerReadsDependencies) {
  const router = new Hono<AppEnv>();

  for (const name of EXPLORER_READS) {
    const operation: Operation = operations.v1[name];

    router.get(`/explorer${toRoutePath(operation.path)}`, cacheControlMiddleware(EXPLORER_CACHE), async function routeExplorerRead(c: AppContext) {
      const { api, config, logger } = resolveDependencies();

      if (!config.CHAIN_INDEXER_API_BASE_URL) throw createError(503, "Explorer data is not available");

      const read = api.v1[name] as Read;

      try {
        return c.json(await read({ ...c.req.query(), ...c.req.param() }, { signal: AbortSignal.timeout(config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS) }));
      } catch (error) {
        if (error instanceof ApiError && isCallerError(error.status)) return c.json(error.body, error.status);

        logger.error({ event: "EXPLORER_READ_FAILED", read: name, error });
        throw createError(502, "Explorer data could not be loaded");
      }
    });
  }

  return router;
}

function toRoutePath(path: string): string {
  return path.replace(/\{(\w+)\}/g, ":$1");
}

function isCallerError(status: number): status is 400 | 404 {
  return status === 400 || status === 404;
}

const logger = createOtelLogger({ context: "ExplorerReads" });

export const explorerReadsRouter = createExplorerReadsRouter(() => ({
  api: container.resolve(CHAIN_INDEXER_API_CLIENT),
  config: container.resolve(CHAIN_INDEXER_CONFIG),
  logger
}));
