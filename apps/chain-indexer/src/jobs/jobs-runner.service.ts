import { inject, singleton } from "tsyringe";

import { BlockArchiveService } from "@src/archive/block-archive.service";
import type { EnvConfig } from "@src/config/env.config";
import { AccountRanksJob } from "@src/jobs/account-ranks/account-ranks.job";
import { ActiveAccountsJob } from "@src/jobs/active-accounts/active-accounts.job";
import { ArchiveCompactionJob } from "@src/jobs/archive-compaction/archive-compaction.job";
import { EscrowCheckJob } from "@src/jobs/escrow-check/escrow-check.job";
import { ExplorerCheckJob } from "@src/jobs/explorer-check/explorer-check.job";
import { GovProposalsJob } from "@src/jobs/gov-proposals/gov-proposals.job";
import { GpuPricesJob } from "@src/jobs/gpu-prices/gpu-prices.job";
import { IbcChannelsJob } from "@src/jobs/ibc-channels/ibc-channels.job";
import { IbcTransfersJob } from "@src/jobs/ibc-transfers/ibc-transfers.job";
import { JobRunRecorder } from "@src/jobs/job-run-recorder.service";
import { JobScheduler } from "@src/jobs/job-scheduler";
import { KeybaseIdentitiesJob } from "@src/jobs/keybase-identities/keybase-identities.job";
import { LeaseMemoDeploymentsJob } from "@src/jobs/lease-memo-deployments/lease-memo-deployments.job";
import { LiveTallyJob } from "@src/jobs/live-tally/live-tally.job";
import { NetworkInfoJob } from "@src/jobs/network-info/network-info.job";
import { PriceHistoryJob } from "@src/jobs/price-history/price-history.job";
import { SignaturePruningJob } from "@src/jobs/signature-pruning/signature-pruning.job";
import { TokensJob } from "@src/jobs/tokens/tokens.job";
import { TransactionDaysJob } from "@src/jobs/transaction-days/transaction-days.job";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { LoggerService } from "@src/providers/logging.provider";

/** The jobs role: the chain-adjacent side tasks on their own schedules, off the ingestion path, until the process is asked to stop. */
@singleton()
export class JobsRunnerService {
  readonly #recorder: JobRunRecorder;
  readonly #priceHistory: PriceHistoryJob;
  readonly #keybaseIdentities: KeybaseIdentitiesJob;
  readonly #escrowCheck: EscrowCheckJob;
  readonly #archiveCompaction: ArchiveCompactionJob;
  readonly #networkInfo: NetworkInfoJob;
  readonly #govProposals: GovProposalsJob;
  readonly #liveTally: LiveTallyJob;
  readonly #signaturePruning: SignaturePruningJob;
  readonly #leaseMemoDeployments: LeaseMemoDeploymentsJob;
  readonly #gpuPrices: GpuPricesJob;
  readonly #accountRanks: AccountRanksJob;
  readonly #activeAccounts: ActiveAccountsJob;
  readonly #transactionDays: TransactionDaysJob;
  readonly #tokens: TokensJob;
  readonly #ibcTransfers: IbcTransfersJob;
  readonly #ibcChannels: IbcChannelsJob;
  readonly #explorerCheck: ExplorerCheckJob;
  readonly #archive: BlockArchiveService;
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  #resolveDisposed: () => void = () => undefined;
  readonly #disposed = new Promise<void>(resolve => {
    this.#resolveDisposed = resolve;
  });

  constructor(
    @inject(JobRunRecorder) recorder: JobRunRecorder,
    @inject(PriceHistoryJob) priceHistory: PriceHistoryJob,
    @inject(KeybaseIdentitiesJob) keybaseIdentities: KeybaseIdentitiesJob,
    @inject(EscrowCheckJob) escrowCheck: EscrowCheckJob,
    @inject(ArchiveCompactionJob) archiveCompaction: ArchiveCompactionJob,
    @inject(NetworkInfoJob) networkInfo: NetworkInfoJob,
    @inject(GovProposalsJob) govProposals: GovProposalsJob,
    @inject(LiveTallyJob) liveTally: LiveTallyJob,
    @inject(SignaturePruningJob) signaturePruning: SignaturePruningJob,
    @inject(LeaseMemoDeploymentsJob) leaseMemoDeployments: LeaseMemoDeploymentsJob,
    @inject(GpuPricesJob) gpuPrices: GpuPricesJob,
    @inject(AccountRanksJob) accountRanks: AccountRanksJob,
    @inject(ActiveAccountsJob) activeAccounts: ActiveAccountsJob,
    @inject(TransactionDaysJob) transactionDays: TransactionDaysJob,
    @inject(TokensJob) tokens: TokensJob,
    @inject(IbcTransfersJob) ibcTransfers: IbcTransfersJob,
    @inject(IbcChannelsJob) ibcChannels: IbcChannelsJob,
    @inject(ExplorerCheckJob) explorerCheck: ExplorerCheckJob,
    @inject(BlockArchiveService) archive: BlockArchiveService,
    @inject(APP_CONFIG) config: EnvConfig,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#recorder = recorder;
    this.#priceHistory = priceHistory;
    this.#keybaseIdentities = keybaseIdentities;
    this.#escrowCheck = escrowCheck;
    this.#archiveCompaction = archiveCompaction;
    this.#networkInfo = networkInfo;
    this.#govProposals = govProposals;
    this.#liveTally = liveTally;
    this.#signaturePruning = signaturePruning;
    this.#leaseMemoDeployments = leaseMemoDeployments;
    this.#gpuPrices = gpuPrices;
    this.#accountRanks = accountRanks;
    this.#activeAccounts = activeAccounts;
    this.#transactionDays = transactionDays;
    this.#tokens = tokens;
    this.#ibcTransfers = ibcTransfers;
    this.#ibcChannels = ibcChannels;
    this.#explorerCheck = explorerCheck;
    this.#archive = archive;
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("JOBS");
  }

  async start(): Promise<void> {
    const scheduler = new JobScheduler(this.#recorder, this.#logger);
    const jobs: string[] = [];

    if (this.#config.PRICE_COINGECKO_ID) {
      scheduler.register({
        name: "price-history",
        intervalMs: this.#config.PRICE_SYNC_INTERVAL_MS,
        timeoutMs: this.#config.JOB_TIMEOUT_MS,
        runAtStart: true,
        run: signal => this.#priceHistory.run(signal)
      });
      jobs.push("price-history");
    }
    scheduler.register({
      name: "keybase-identities",
      intervalMs: this.#config.KEYBASE_SYNC_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#keybaseIdentities.run(signal)
    });
    jobs.push("keybase-identities");
    scheduler.register({
      name: "escrow-check",
      intervalMs: this.#config.ESCROW_CHECK_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#escrowCheck.run(signal)
    });
    jobs.push("escrow-check");
    scheduler.register({
      name: "network-info",
      intervalMs: this.#config.NETWORK_INFO_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#networkInfo.run(signal)
    });
    jobs.push("network-info");
    scheduler.register({
      name: "gov-proposals",
      intervalMs: this.#config.GOV_PROPOSALS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#govProposals.run(signal)
    });
    jobs.push("gov-proposals");
    scheduler.register({
      name: "live-tally",
      intervalMs: this.#config.LIVE_TALLY_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#liveTally.run(signal)
    });
    jobs.push("live-tally");
    scheduler.register({
      name: "signature-pruning",
      intervalMs: this.#config.VALIDATOR_SIGNATURE_PRUNE_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: () => this.#signaturePruning.run()
    });
    jobs.push("signature-pruning");
    scheduler.register({
      name: "lease-memo-deployments",
      intervalMs: this.#config.LEASE_MEMO_DEPLOYMENTS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#leaseMemoDeployments.run(signal)
    });
    jobs.push("lease-memo-deployments");
    scheduler.register({
      name: "gpu-prices",
      intervalMs: this.#config.GPU_PRICES_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#gpuPrices.run(signal)
    });
    jobs.push("gpu-prices");
    scheduler.register({
      name: "account-ranks",
      intervalMs: this.#config.ACCOUNT_RANKS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: () => this.#accountRanks.run()
    });
    jobs.push("account-ranks");
    scheduler.register({
      name: "active-accounts",
      intervalMs: this.#config.ACTIVE_ACCOUNTS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#activeAccounts.run(signal)
    });
    jobs.push("active-accounts");
    scheduler.register({
      name: "transaction-days",
      intervalMs: this.#config.TRANSACTION_DAYS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#transactionDays.run(signal)
    });
    jobs.push("transaction-days");
    scheduler.register({
      name: "tokens",
      intervalMs: this.#config.TOKENS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#tokens.run(signal)
    });
    jobs.push("tokens");
    scheduler.register({
      name: "ibc-transfers",
      intervalMs: this.#config.IBC_TRANSFERS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#ibcTransfers.run(signal)
    });
    jobs.push("ibc-transfers");
    scheduler.register({
      name: "ibc-channels",
      intervalMs: this.#config.IBC_CHANNELS_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#ibcChannels.run(signal)
    });
    jobs.push("ibc-channels");
    scheduler.register({
      name: "explorer-check",
      intervalMs: this.#config.EXPLORER_CHECK_INTERVAL_MS,
      timeoutMs: this.#config.JOB_TIMEOUT_MS,
      runAtStart: true,
      run: signal => this.#explorerCheck.run(signal)
    });
    jobs.push("explorer-check");
    if (this.#archive.isEnabled()) {
      scheduler.register({
        name: "archive-compaction",
        intervalMs: this.#config.ARCHIVE_COMPACTION_INTERVAL_MS,
        timeoutMs: this.#config.JOB_TIMEOUT_MS,
        runAtStart: true,
        run: signal => this.#archiveCompaction.run(signal)
      });
      jobs.push("archive-compaction");
    }

    scheduler.start();
    this.#logger.info({ event: "JOBS_STARTED", jobs });

    await this.#disposed;
    await scheduler.stop();
    this.#logger.info({ event: "JOBS_STOPPED" });
  }

  async dispose(): Promise<void> {
    this.#resolveDisposed();
  }
}
