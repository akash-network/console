import { inject, singleton } from "tsyringe";

import { type CreateLogger, type JobHandler, type JobPayload, type JobPermissions, LOGGER_FACTORY } from "@src/core";
import { BlockEmailDomainOfTerminatedAccount } from "@src/workload-abuse/events/block-email-domain-of-terminated-account";
import { EmailDomainBlockService } from "@src/workload-abuse/services/email-domain-block/email-domain-block.service";
import { WorkloadAbuseInstrumentationService } from "@src/workload-abuse/services/workload-abuse-instrumentation/workload-abuse-instrumentation.service";

@singleton()
export class BlockEmailDomainOfTerminatedAccountHandler implements JobHandler<BlockEmailDomainOfTerminatedAccount> {
  public readonly accepts = BlockEmailDomainOfTerminatedAccount;

  public readonly concurrency = 1;

  public readonly policy = "stately";

  private readonly logger: ReturnType<CreateLogger>;

  constructor(
    private readonly emailDomainBlockService: EmailDomainBlockService,
    private readonly instrumentation: WorkloadAbuseInstrumentationService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.logger = createLogger({ context: BlockEmailDomainOfTerminatedAccountHandler.name });
  }

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ userId }: JobPayload<BlockEmailDomainOfTerminatedAccount>): Promise<void> {
    try {
      await this.emailDomainBlockService.blockDomainOfTerminatedAccount(userId);
    } catch (error) {
      this.instrumentation.recordDomainBlock("failed");
      this.logger.error({ event: "EMAIL_DOMAIN_AUTO_BLOCK_FAILED", trigger: "account_terminated", userId, error });
      throw error;
    }
  }
}
