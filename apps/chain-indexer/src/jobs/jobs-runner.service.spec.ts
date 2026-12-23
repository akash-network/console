import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import type { AccountRanksJob } from "@src/jobs/account-ranks/account-ranks.job";
import type { ActiveAccountsJob } from "@src/jobs/active-accounts/active-accounts.job";
import type { ArchiveCompactionJob } from "@src/jobs/archive-compaction/archive-compaction.job";
import type { EscrowCheckJob } from "@src/jobs/escrow-check/escrow-check.job";
import type { ExplorerCheckJob } from "@src/jobs/explorer-check/explorer-check.job";
import type { GovProposalsJob } from "@src/jobs/gov-proposals/gov-proposals.job";
import type { GpuPricesJob } from "@src/jobs/gpu-prices/gpu-prices.job";
import type { IbcChannelsJob } from "@src/jobs/ibc-channels/ibc-channels.job";
import type { IbcTransfersJob } from "@src/jobs/ibc-transfers/ibc-transfers.job";
import type { JobRunRecorder } from "@src/jobs/job-run-recorder.service";
import { JobsRunnerService } from "@src/jobs/jobs-runner.service";
import type { KeybaseIdentitiesJob } from "@src/jobs/keybase-identities/keybase-identities.job";
import type { LeaseMemoDeploymentsJob } from "@src/jobs/lease-memo-deployments/lease-memo-deployments.job";
import type { LiveTallyJob } from "@src/jobs/live-tally/live-tally.job";
import type { NetworkInfoJob } from "@src/jobs/network-info/network-info.job";
import type { PriceHistoryJob } from "@src/jobs/price-history/price-history.job";
import type { SignaturePruningJob } from "@src/jobs/signature-pruning/signature-pruning.job";
import type { TokensJob } from "@src/jobs/tokens/tokens.job";
import type { TransactionDaysJob } from "@src/jobs/transaction-days/transaction-days.job";
import type { LoggerService } from "@src/providers/logging.provider";

describe(JobsRunnerService.name, () => {
  it("runs the live tally on its own interval", async () => {
    vi.useFakeTimers();
    const { runner, liveTally } = setup({ coinId: "", liveTallyIntervalMs: 1_000 });

    const running = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await running;
    vi.useRealTimers();

    expect(liveTally.run).toHaveBeenCalledTimes(2);
  });

  it("runs the price, keybase, escrow check, network info, gov proposals, live tally, signature pruning, lease memo deployments, gpu prices, account ranks, active accounts, transaction days, tokens, ibc transfers and ibc channels jobs at start and stops them on dispose", async () => {
    const {
      runner,
      priceHistory,
      keybase,
      escrowCheck,
      networkInfo,
      govProposals,
      liveTally,
      signaturePruning,
      leaseMemoDeployments,
      gpuPrices,
      accountRanks,
      activeAccounts,
      transactionDays,
      tokens,
      ibcTransfers,
      ibcChannels,
      explorerCheck,
      recorder
    } = setup({
      coinId: "akash-network"
    });

    const started = runner.start();
    await vi.waitFor(() => expect(recorder.onSuccess).toHaveBeenCalledTimes(16));
    await runner.dispose();
    await started;

    expect(priceHistory.run).toHaveBeenCalledTimes(1);
    expect(keybase.run).toHaveBeenCalledTimes(1);
    expect(escrowCheck.run).toHaveBeenCalledTimes(1);
    expect(networkInfo.run).toHaveBeenCalledTimes(1);
    expect(govProposals.run).toHaveBeenCalledTimes(1);
    expect(liveTally.run).toHaveBeenCalledTimes(1);
    expect(signaturePruning.run).toHaveBeenCalledTimes(1);
    expect(leaseMemoDeployments.run).toHaveBeenCalledTimes(1);
    expect(gpuPrices.run).toHaveBeenCalledTimes(1);
    expect(accountRanks.run).toHaveBeenCalledTimes(1);
    expect(activeAccounts.run).toHaveBeenCalledTimes(1);
    expect(transactionDays.run).toHaveBeenCalledTimes(1);
    expect(tokens.run).toHaveBeenCalledTimes(1);
    expect(ibcTransfers.run).toHaveBeenCalledTimes(1);
    expect(ibcChannels.run).toHaveBeenCalledTimes(1);
    expect(explorerCheck.run).toHaveBeenCalledTimes(1);
    expect(recorder.onStart).toHaveBeenCalledWith("price-history");
    expect(recorder.onStart).toHaveBeenCalledWith("keybase-identities");
    expect(recorder.onStart).toHaveBeenCalledWith("escrow-check");
    expect(recorder.onStart).toHaveBeenCalledWith("network-info");
    expect(recorder.onStart).toHaveBeenCalledWith("gov-proposals");
    expect(recorder.onStart).toHaveBeenCalledWith("live-tally");
    expect(recorder.onStart).toHaveBeenCalledWith("signature-pruning");
    expect(recorder.onStart).toHaveBeenCalledWith("lease-memo-deployments");
    expect(recorder.onStart).toHaveBeenCalledWith("gpu-prices");
    expect(recorder.onStart).toHaveBeenCalledWith("account-ranks");
    expect(recorder.onStart).toHaveBeenCalledWith("active-accounts");
    expect(recorder.onStart).toHaveBeenCalledWith("transaction-days");
    expect(recorder.onStart).toHaveBeenCalledWith("tokens");
    expect(recorder.onStart).toHaveBeenCalledWith("ibc-transfers");
    expect(recorder.onStart).toHaveBeenCalledWith("ibc-channels");
    expect(recorder.onStart).toHaveBeenCalledWith("explorer-check");
  });

  it("reconciles the gov proposals again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, govProposals } = setup({ coinId: "", govProposalsIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(govProposals.run).toHaveBeenCalledTimes(2);
  });

  it("prunes the commit signatures again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, signaturePruning } = setup({ coinId: "", signaturePruneIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(signaturePruning.run).toHaveBeenCalledTimes(2);
  });

  it("folds the lease memo deployments again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, leaseMemoDeployments } = setup({ coinId: "", leaseMemoDeploymentsIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(leaseMemoDeployments.run).toHaveBeenCalledTimes(2);
  });

  it("folds the gpu prices again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, gpuPrices } = setup({ coinId: "", gpuPricesIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(gpuPrices.run).toHaveBeenCalledTimes(2);
  });

  it("ranks the accounts again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, accountRanks } = setup({ coinId: "", accountRanksIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(accountRanks.run).toHaveBeenCalledTimes(2);
  });

  it("counts the active accounts again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, activeAccounts } = setup({ coinId: "", activeAccountsIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(activeAccounts.run).toHaveBeenCalledTimes(2);
  });

  it("folds the transaction days again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, transactionDays } = setup({ coinId: "", transactionDaysIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(transactionDays.run).toHaveBeenCalledTimes(2);
  });

  it("reads the tokens again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, tokens } = setup({ coinId: "", tokensIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(tokens.run).toHaveBeenCalledTimes(2);
  });

  it("folds the transfers with other chains again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, ibcTransfers } = setup({ coinId: "", ibcTransfersIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(ibcTransfers.run).toHaveBeenCalledTimes(2);
  });

  it("reads the channels to other chains again after their own interval", async () => {
    vi.useFakeTimers();
    const { runner, ibcChannels } = setup({ coinId: "", ibcChannelsIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(ibcChannels.run).toHaveBeenCalledTimes(2);
  });

  it("checks the explorer against the chain again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, explorerCheck } = setup({ coinId: "", explorerCheckIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(explorerCheck.run).toHaveBeenCalledTimes(2);
  });

  it("snapshots the network info again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, networkInfo } = setup({ coinId: "", networkInfoIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(networkInfo.run).toHaveBeenCalledTimes(2);
  });

  it("checks the escrow again after its own interval", async () => {
    vi.useFakeTimers();
    const { runner, escrowCheck } = setup({ coinId: "", escrowCheckIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(escrowCheck.run).toHaveBeenCalledTimes(2);
  });

  it("leaves the price job out when no coin id is configured", async () => {
    const { runner, priceHistory, keybase, logger } = setup({ coinId: "" });

    const started = runner.start();
    await vi.waitFor(() => expect(keybase.run).toHaveBeenCalledTimes(1));
    await runner.dispose();
    await started;

    expect(priceHistory.run).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "JOBS_STARTED",
        jobs: [
          "keybase-identities",
          "escrow-check",
          "network-info",
          "gov-proposals",
          "live-tally",
          "signature-pruning",
          "lease-memo-deployments",
          "gpu-prices",
          "account-ranks",
          "active-accounts",
          "transaction-days",
          "tokens",
          "ibc-transfers",
          "ibc-channels",
          "explorer-check"
        ]
      })
    );
  });

  it("compacts the archive at start and again after its own interval when an archive is configured", async () => {
    vi.useFakeTimers();
    const { runner, archiveCompaction, logger } = setup({ coinId: "", hasArchive: true, archiveCompactionIntervalMs: 1_000 });

    const started = runner.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await runner.dispose();
    await started;
    vi.useRealTimers();

    expect(archiveCompaction.run).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "JOBS_STARTED",
        jobs: [
          "keybase-identities",
          "escrow-check",
          "network-info",
          "gov-proposals",
          "live-tally",
          "signature-pruning",
          "lease-memo-deployments",
          "gpu-prices",
          "account-ranks",
          "active-accounts",
          "transaction-days",
          "tokens",
          "ibc-transfers",
          "ibc-channels",
          "explorer-check",
          "archive-compaction"
        ]
      })
    );
  });

  it("leaves the archive compaction out when no archive is configured", async () => {
    const { runner, keybase, archiveCompaction } = setup({ coinId: "" });

    const started = runner.start();
    await vi.waitFor(() => expect(keybase.run).toHaveBeenCalledTimes(1));
    await runner.dispose();
    await started;

    expect(archiveCompaction.run).not.toHaveBeenCalled();
  });

  function setup(input: {
    coinId: string;
    escrowCheckIntervalMs?: number;
    hasArchive?: boolean;
    archiveCompactionIntervalMs?: number;
    networkInfoIntervalMs?: number;
    govProposalsIntervalMs?: number;
    liveTallyIntervalMs?: number;
    signaturePruneIntervalMs?: number;
    leaseMemoDeploymentsIntervalMs?: number;
    gpuPricesIntervalMs?: number;
    accountRanksIntervalMs?: number;
    activeAccountsIntervalMs?: number;
    transactionDaysIntervalMs?: number;
    tokensIntervalMs?: number;
    ibcTransfersIntervalMs?: number;
    ibcChannelsIntervalMs?: number;
    explorerCheckIntervalMs?: number;
  }) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      INDEXER_ROLE: "jobs",
      PRICE_COINGECKO_ID: input.coinId,
      ESCROW_CHECK_INTERVAL_MS: input.escrowCheckIntervalMs,
      ARCHIVE_COMPACTION_INTERVAL_MS: input.archiveCompactionIntervalMs,
      NETWORK_INFO_INTERVAL_MS: input.networkInfoIntervalMs,
      GOV_PROPOSALS_INTERVAL_MS: input.govProposalsIntervalMs,
      LIVE_TALLY_INTERVAL_MS: input.liveTallyIntervalMs,
      VALIDATOR_SIGNATURE_PRUNE_INTERVAL_MS: input.signaturePruneIntervalMs,
      LEASE_MEMO_DEPLOYMENTS_INTERVAL_MS: input.leaseMemoDeploymentsIntervalMs,
      GPU_PRICES_INTERVAL_MS: input.gpuPricesIntervalMs,
      ACCOUNT_RANKS_INTERVAL_MS: input.accountRanksIntervalMs,
      ACTIVE_ACCOUNTS_INTERVAL_MS: input.activeAccountsIntervalMs,
      TRANSACTION_DAYS_INTERVAL_MS: input.transactionDaysIntervalMs,
      TOKENS_INTERVAL_MS: input.tokensIntervalMs,
      IBC_TRANSFERS_INTERVAL_MS: input.ibcTransfersIntervalMs,
      IBC_CHANNELS_INTERVAL_MS: input.ibcChannelsIntervalMs,
      EXPLORER_CHECK_INTERVAL_MS: input.explorerCheckIntervalMs
    });
    const recorder = mock<JobRunRecorder>();
    recorder.onStart.mockResolvedValue(undefined);
    recorder.onSuccess.mockResolvedValue(undefined);
    recorder.onFailure.mockResolvedValue(undefined);
    const priceHistory = mock<PriceHistoryJob>();
    priceHistory.run.mockResolvedValue(undefined);
    const keybase = mock<KeybaseIdentitiesJob>();
    keybase.run.mockResolvedValue(undefined);
    const escrowCheck = mock<EscrowCheckJob>();
    escrowCheck.run.mockResolvedValue(undefined);
    const archiveCompaction = mock<ArchiveCompactionJob>();
    archiveCompaction.run.mockResolvedValue(undefined);
    const networkInfo = mock<NetworkInfoJob>();
    networkInfo.run.mockResolvedValue(undefined);
    const govProposals = mock<GovProposalsJob>();
    govProposals.run.mockResolvedValue(undefined);
    const liveTally = mock<LiveTallyJob>();
    liveTally.run.mockResolvedValue(undefined);
    const signaturePruning = mock<SignaturePruningJob>();
    signaturePruning.run.mockResolvedValue(undefined);
    const leaseMemoDeployments = mock<LeaseMemoDeploymentsJob>();
    leaseMemoDeployments.run.mockResolvedValue(undefined);
    const gpuPrices = mock<GpuPricesJob>();
    gpuPrices.run.mockResolvedValue(undefined);
    const accountRanks = mock<AccountRanksJob>();
    accountRanks.run.mockResolvedValue(undefined);
    const activeAccounts = mock<ActiveAccountsJob>();
    activeAccounts.run.mockResolvedValue(undefined);
    const transactionDays = mock<TransactionDaysJob>();
    transactionDays.run.mockResolvedValue(undefined);
    const tokens = mock<TokensJob>();
    tokens.run.mockResolvedValue(undefined);
    const ibcTransfers = mock<IbcTransfersJob>();
    ibcTransfers.run.mockResolvedValue(undefined);
    const ibcChannels = mock<IbcChannelsJob>();
    ibcChannels.run.mockResolvedValue(undefined);
    const explorerCheck = mock<ExplorerCheckJob>();
    explorerCheck.run.mockResolvedValue(undefined);
    const archive = mock<BlockArchiveService>();
    archive.isEnabled.mockReturnValue(input.hasArchive ?? false);
    const logger = mock<LoggerService>();

    const runner = new JobsRunnerService(
      recorder,
      priceHistory,
      keybase,
      escrowCheck,
      archiveCompaction,
      networkInfo,
      govProposals,
      liveTally,
      signaturePruning,
      leaseMemoDeployments,
      gpuPrices,
      accountRanks,
      activeAccounts,
      transactionDays,
      tokens,
      ibcTransfers,
      ibcChannels,
      explorerCheck,
      archive,
      config,
      logger
    );
    return {
      runner,
      recorder,
      priceHistory,
      keybase,
      escrowCheck,
      archiveCompaction,
      networkInfo,
      govProposals,
      liveTally,
      signaturePruning,
      leaseMemoDeployments,
      gpuPrices,
      accountRanks,
      activeAccounts,
      transactionDays,
      tokens,
      ibcTransfers,
      ibcChannels,
      explorerCheck,
      logger
    };
  }
});
