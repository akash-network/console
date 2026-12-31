import * as dbSchemas from "@akashnetwork/database/dbSchemas";
import * as akashSchemas from "@akashnetwork/database/dbSchemas/akash";
import * as baseSchemas from "@akashnetwork/database/dbSchemas/base";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { Sequelize } from "sequelize-typescript";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BlockRepository } from "@src/chain/repositories/block.repository";
import type { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { DelegatedEndpoint } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { ProviderVerificationReadinessService } from "@src/provider/provider-verification/provider-verification-readiness.service";

const SOURCE_ROOT = path.resolve(__dirname, "../..");
const CHAIN_INDEXER_MIGRATIONS = path.resolve(__dirname, "../../../../chain-indexer/drizzle");

const CHAIN_DB_USAGE = /CHAIN_DB|BoundedChainQueryService|import\s+\{[^}]*\}\s+from\s+"@akashnetwork\/database\/dbSchemas/;
const MODEL_IMPORT = /import\s+\{([^}]*)\}\s+from\s+"@akashnetwork\/database\/dbSchemas(?:\/(akash|base))?"/g;
const SCHEMA_MODULES = { "": dbSchemas, akash: akashSchemas, base: baseSchemas } as Record<string, Record<string, unknown>>;

const PROVIDER_INVENTORY_TABLES = ["providerSnapshot", "providerSnapshotNode", "providerSnapshotNodeCPU", "providerSnapshotNodeGPU", "providerSnapshotStorage"];

const LEGACY_ONLY_READS: { file: string; endpoint: DelegatedEndpoint | "providerVerification"; tables: string[] }[] = [
  {
    file: "provider/provider-verification/provider-verification.repository.ts",
    endpoint: "providerVerification",
    tables: [
      "provider_maintenance",
      "verification_attestation",
      "verification_attestation_capability",
      "verification_audit_escrow",
      "verification_audit_escrow_capability",
      "verification_block_event",
      "verification_discrepancy",
      "verification_grace",
      "verification_grace_discrepancy",
      "verification_params",
      "verification_provider_bond",
      "verification_provider_bond_unbonding",
      "verification_provider_observation",
      "verification_provider_snapshot",
      "verification_reconcile_target"
    ]
  },
  {
    file: "provider/provider-verification/provider-verification-tier-demotion.repository.ts",
    endpoint: "providerVerification",
    tables: [
      "verification_block_event",
      "verification_params",
      "verification_provider_tier_demotion",
      "verification_provider_tier_stream",
      "verification_reconcile_target"
    ]
  },
  {
    file: "billing/repositories/deployment-allowance-history/deployment-allowance-history.repository.ts",
    endpoint: "grantChanges",
    tables: ["transaction", "transaction_event", "transaction_event_attribute", "message"]
  },
  { file: "billing/repositories/deployment-spend/deployment-spend.repository.ts", endpoint: "deploymentDeposits", tables: ["transaction", "message"] },
  { file: "billing/services/financial-stats/financial-stats.service.ts", endpoint: "providerLeaseRevenues", tables: ["transaction", "message"] },
  { file: "block/repositories/akash-block/akash-block.repository.ts", endpoint: "blocks", tables: ["transaction", "message"] },
  {
    file: "dashboard/repositories/grant-message/grant-message.repository.ts",
    endpoint: "grantMessages",
    tables: ["addressReference", "transaction", "message"]
  },
  {
    file: "dashboard/repositories/owner-freeze/owner-freeze.repository.ts",
    endpoint: "ownerWalletFreezes",
    tables: ["transaction", "transaction_event", "message"]
  },
  { file: "deployment/repositories/deployment/deployment.repository.ts", endpoint: "gpuDeploymentBids", tables: ["transaction", "message"] },
  { file: "deployment/repositories/message/message.repository.ts", endpoint: "deploymentMessages", tables: ["transaction", "message"] },
  { file: "transaction/repositories/transaction/transaction.repository.ts", endpoint: "transactions", tables: ["addressReference", "transaction", "message"] },
  {
    file: "transaction/repositories/transaction/transaction.repository.ts",
    endpoint: "addressTransactions",
    tables: ["addressReference", "transaction", "message"]
  }
];

describe("chain database reads", () => {
  it("reads only tables the chain-indexer database serves, apart from the listed legacy-only and provider-inventory reads", () => {
    const { served, reads } = setup();

    const unserved = reads.filter(
      ({ file, table }) =>
        !served.has(table) && !PROVIDER_INVENTORY_TABLES.includes(table) && !LEGACY_ONLY_READS.some(read => read.file === file && read.tables.includes(table))
    );

    expect(unserved).toEqual([]);
  });

  it("prevents legacy-only reads once the chain database is chain-indexer's", async () => {
    const { delegationOnChainIndexerDb, config } = setup();
    const blockRepository = mock<BlockRepository>();
    const blockHttpService = mock<BlockHttpService>();
    const coreConfig = mock<CoreConfigService>();
    blockRepository.getLatestProcessedHeight.mockResolvedValue(100);
    blockHttpService.getCurrentHeight.mockResolvedValue(100);
    coreConfig.get.calledWith("AEP86_PROVIDER_VERIFICATION_MAX_INDEXER_LAG_BLOCKS").mockReturnValue(2);
    const readiness = new ProviderVerificationReadinessService(blockRepository, blockHttpService, coreConfig, config, vi.fn<CreateLogger>());

    const verificationReady = await readiness.isReady();
    const endpointsWithFallback = LEGACY_ONLY_READS.filter(({ endpoint }) =>
      endpoint === "providerVerification" ? verificationReady : !delegationOnChainIndexerDb.isChainIndexerOnly(endpoint)
    );
    expect(endpointsWithFallback).toEqual([]);
  });

  it("lists no legacy-only read that the source no longer makes", () => {
    const { reads } = setup();

    const stale = LEGACY_ONLY_READS.flatMap(({ file, tables }) =>
      tables.filter(table => !reads.some(read => read.file === file && read.table === table)).map(table => ({ file, table }))
    );

    expect(stale).toEqual([]);
  });

  it("finds the legacy compatibility views and the reads of models and raw SQL", () => {
    const { served, reads } = setup();

    expect([...served]).toEqual(expect.arrayContaining(["deployment", "deploymentGroup", "lease", "block", "day", "provider", "validator"]));
    expect(served.has("transaction")).toBe(false);
    expect(reads).toEqual(
      expect.arrayContaining([
        { file: "validator/repositories/validator/validator.repository.ts", table: "validator" },
        { file: "deployment/repositories/lease/lease.repository.ts", table: "lease" },
        { file: "billing/repositories/deployment-allowance-history/deployment-allowance-history.repository.ts", table: "transaction_event_attribute" }
      ])
    );
  });

  function setup() {
    initializeChainModels();
    const reads = chainDbSourceFiles().flatMap(({ file, content }) =>
      [...new Set([...modelTablesOf(content), ...sqlTablesOf(content)])].map(table => ({ file, table }))
    );
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000,
      CHAIN_DB_SOURCE: "chain-indexer"
    };
    const delegationOnChainIndexerDb = new ChainIndexerDelegationService(config, mock<FeatureFlagsService>({ isEnabled: vi.fn(() => false) }));
    return { served: legacyCompatViews(), reads, delegationOnChainIndexerDb, config };
  }

  function initializeChainModels() {
    return new Sequelize({ dialect: "postgres", dialectModule: pg, models: dbSchemas.chainModels, define: { timestamps: false, freezeTableName: true } });
  }

  function chainDbSourceFiles() {
    return readdirSync(SOURCE_ROOT, { recursive: true, encoding: "utf8" })
      .filter(file => file.endsWith(".ts") && !/\.(spec|integration|functional)\.ts$/.test(file))
      .map(file => ({ file, content: readFileSync(path.join(SOURCE_ROOT, file), "utf8") }))
      .filter(({ content }) => CHAIN_DB_USAGE.test(content));
  }

  function modelTablesOf(content: string) {
    return [...content.matchAll(MODEL_IMPORT)].flatMap(([, specifiers, schema = ""]) =>
      specifiers
        .split(",")
        .map(specifier => specifier.trim().split(/\s+as\s+/)[0])
        .filter(name => name && !name.startsWith("type "))
        .map(name => SCHEMA_MODULES[schema][name])
        .filter((model): model is { getTableName(): string } => typeof model === "function" && "getTableName" in model)
        .map(model => model.getTableName())
    );
  }

  function sqlTablesOf(content: string) {
    const sql = (content.match(/`[^`]*`/g) ?? [])
      .join("\n")
      .replace(/\bEXTRACT\s*\(\s*\w+\s+FROM\b/gi, "(")
      .replace(/\bDISTINCT\s+FROM\b/gi, "=");
    const cteNames = new Set([...sql.matchAll(/(?:\bWITH|,|`)\s*(?:RECURSIVE\s+)?(\w+)\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi)].map(([, name]) => name));
    return [...sql.matchAll(/(?<!:)\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?(?:"([^"]+)"|([A-Za-z_]\w*)(?![\w.]|\s*\())/gi)]
      .map(([, quoted, unquoted]) => quoted ?? unquoted.toLowerCase())
      .filter(table => !cteNames.has(table));
  }

  function legacyCompatViews() {
    const views = new Set<string>();
    const statements = readdirSync(CHAIN_INDEXER_MIGRATIONS)
      .filter(file => file.endsWith(".sql"))
      .sort()
      .flatMap(file => [
        ...readFileSync(path.join(CHAIN_INDEXER_MIGRATIONS, file), "utf8").matchAll(
          /\b(CREATE(?:\s+OR\s+REPLACE)?|DROP)\s+VIEW\s+(?:IF\s+EXISTS\s+)?legacy_compat\.(?:"([^"]+)"|(\w+))/gi
        )
      ]);
    for (const [, verb, quoted, unquoted] of statements) {
      const view = quoted ?? unquoted.toLowerCase();
      if (verb.toUpperCase() === "DROP") views.delete(view);
      else views.add(view);
    }
    return views;
  }
});
