import { subDays, subHours } from "date-fns";
import { inject, singleton } from "tsyringe";

import type { UserWalletOutput } from "@src/billing/repositories";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { TxService } from "@src/core/services/tx/tx.service";
import type { UserOutput } from "@src/user/repositories";
import { hashAccount, hashBrowserId, hashFingerprint } from "@src/workload-abuse/lib/account-hashes/account-hashes";
import {
  type DeletedTrialAccountHashes,
  type DeletedTrialAccountOutput,
  DeletedTrialAccountRepository
} from "@src/workload-abuse/repositories/deleted-trial-account/deleted-trial-account.repository";
import { ReviewRefusedTrial } from "@src/workload-abuse/services/review-refused-trial/review-refused-trial.handler";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";

type Account = Pick<UserOutput, "id" | "userId" | "email" | "emailVerified" | "lastFingerprint" | "lastBrowserId">;

interface TrialRefusal {
  latestDeletion: DeletedTrialAccountOutput;
  deletionsOnRecord: number;
}

@singleton()
export class DeletedTrialAccountService {
  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly deletedTrialAccountRepository: DeletedTrialAccountRepository,
    private readonly workloadAbuseConfigService: WorkloadAbuseConfigService,
    private readonly jobQueueService: JobQueueService,
    private readonly txService: TxService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: DeletedTrialAccountService.name });
  }

  async remember(account: Account, wallet: Pick<UserWalletOutput, "address" | "activatedAt" | "isTrialing"> | undefined): Promise<void> {
    const memoryDays = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS");
    if (!memoryDays || !wallet?.activatedAt || !wallet.isTrialing) return;

    if (this.#isE2eAccount(account)) {
      this.logger.info({ event: "DELETED_TRIAL_ACCOUNT_NOT_REMEMBERED_FOR_E2E", userId: account.id });
      return;
    }

    const hashes = this.#hashesOf(account, { includesBrowserId: this.#browserMatchMode() !== "off" });
    if (Object.values(hashes).every(hash => !hash)) return;

    await this.deletedTrialAccountRepository.deleteOlderThan(subDays(new Date(), memoryDays));
    await this.deletedTrialAccountRepository.create({ ...hashes, walletAddress: wallet.address });
    this.logger.info({ event: "DELETED_TRIAL_ACCOUNT_REMEMBERED", userId: account.id });
  }

  async forgetRefusalsOf(account: Pick<Account, "id">): Promise<void> {
    await this.deletedTrialAccountRepository.clearRefusalsOf(account.id);
  }

  /** The review is queued in the transaction that marks the refusal, so it is raised once per refused account and never lost. */
  async refusesTrialOf(account: Account): Promise<boolean> {
    const browserMatchMode = this.#browserMatchMode();
    const refusal = await this.#findRefusalOf(account, this.#lookupHashesOf(account, { includesBrowserId: browserMatchMode === "enforce" }));
    if (!refusal) {
      if (browserMatchMode === "report") await this.#reportBrowserIdRefusalOf(account);
      return false;
    }

    const { latestDeletion, deletionsOnRecord } = refusal;

    await this.txService.transaction(async () => {
      const isFirstRefusal = await this.deletedTrialAccountRepository.markRefusedOnce(latestDeletion.id, account.id);
      if (!isFirstRefusal) return;

      await this.jobQueueService.enqueue(
        new ReviewRefusedTrial({
          userId: account.id,
          deletedAccount: { walletAddress: latestDeletion.walletAddress, deletedAt: latestDeletion.createdAt.toISOString(), deletionsOnRecord }
        })
      );
    });

    this.logger.info({ event: "TRIAL_REFUSED_AFTER_ACCOUNT_DELETION", userId: account.id, deletionsOnRecord });
    return true;
  }

  async #reportBrowserIdRefusalOf(account: Account): Promise<void> {
    if (!account.lastBrowserId) return;

    const refusal = await this.#findRefusalOf(account, this.#lookupHashesOf(account, { includesBrowserId: true }));
    if (!refusal) return;

    this.logger.info({ event: "TRIAL_REFUSED_AFTER_ACCOUNT_DELETION_BROWSER_DRY_RUN", userId: account.id, deletionsOnRecord: refusal.deletionsOnRecord });
  }

  async #findRefusalOf(account: Account, hashes: DeletedTrialAccountHashes): Promise<TrialRefusal | undefined> {
    const memoryDays = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS");
    if (!memoryDays) return undefined;

    const now = new Date();
    const deletions = await this.deletedTrialAccountRepository.findByAnyHashSince(hashes, subDays(now, memoryDays));
    const [latestDeletion] = deletions;
    if (!latestDeletion) return undefined;

    const cooldownHours = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS");
    const maxReturns = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS");
    const isInCooldown = latestDeletion.createdAt > subHours(now, cooldownHours);
    const isOverMaxReturns = deletions.length > maxReturns;

    return isInCooldown || isOverMaxReturns ? { latestDeletion, deletionsOnRecord: deletions.length } : undefined;
  }

  /** Only the e2e inbox receives mail for its domain, so a verified address on it cannot belong to anyone else. */
  #isE2eAccount({ email, emailVerified }: Account): boolean {
    const e2eEmailDomain = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN");

    return !!e2eEmailDomain && !!emailVerified && !!email && email.trim().toLowerCase().endsWith(`@${e2eEmailDomain}`);
  }

  #browserMatchMode() {
    return this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE");
  }

  #lookupHashesOf(account: Account, options: { includesBrowserId: boolean }): DeletedTrialAccountHashes {
    const hashes = this.#hashesOf(account, options);
    const matchesFingerprint = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT");

    return matchesFingerprint ? hashes : { ...hashes, fingerprintHash: null };
  }

  #hashesOf(account: Account, { includesBrowserId }: { includesBrowserId: boolean }): DeletedTrialAccountHashes {
    const secret = this.workloadAbuseConfigService.get("WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET");

    return {
      ...hashAccount(secret, account),
      fingerprintHash: hashFingerprint(secret, account.lastFingerprint),
      browserIdHash: includesBrowserId ? hashBrowserId(secret, account.lastBrowserId) : null
    };
  }
}
