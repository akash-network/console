import { inject, singleton } from "tsyringe";

import { nextSignedTransactionAuditAt } from "@src/billing/lib/signed-transaction-audit-schedule/signed-transaction-audit-schedule";
import { type CreateLogger, type JobHandler, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import { AuditSignedTransactions, auditSignedTransactionsKeyFor } from "./audit-signed-transactions.job";
import { SignedTransactionAuditService } from "./signed-transaction-audit.service";

@singleton()
export class AuditSignedTransactionsHandler implements JobHandler<AuditSignedTransactions> {
  public readonly accepts = AuditSignedTransactions;

  /** With the singletonKey of each run, keeps every replica's seed from queueing the same run twice. */
  public readonly policy = "exclusive";

  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly signedTransactionAuditService: SignedTransactionAuditService,
    private readonly jobQueueService: JobQueueService,
    private readonly coreConfigService: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: AuditSignedTransactionsHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  /** A run that fails is not retried, because the run after it compares the same blocks. */
  async scheduleNextRun(now: Date): Promise<void> {
    const runAt = nextSignedTransactionAuditAt(now).toISOString();

    await this.jobQueueService.enqueue(new AuditSignedTransactions({ runAt }), {
      singletonKey: auditSignedTransactionsKeyFor(this.coreConfigService.get("NETWORK"), runAt),
      startAfter: runAt,
      retryLimit: 0
    });
  }

  /** Every replica seeds on boot, so a failure here waits for the next boot rather than keeping the workers down. */
  async seedNextRun(now: Date): Promise<void> {
    try {
      await this.scheduleNextRun(now);
    } catch (error) {
      this.#logger.error({ event: "SIGNED_TRANSACTION_AUDIT_SCHEDULE_FAILED", error });
    }
  }

  /** The next run is queued before this one reads anything, so a run that fails leaves the one after it in place. */
  async handle(): Promise<void> {
    await this.scheduleNextRun(new Date());
    await this.signedTransactionAuditService.audit();
  }
}
