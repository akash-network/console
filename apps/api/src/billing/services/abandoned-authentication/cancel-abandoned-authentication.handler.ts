import { singleton } from "tsyringe";

import { StripeTransactionService } from "@src/billing/services/stripe-transaction/stripe-transaction.service";
import { type JobHandler, type JobPayload, type JobPermissions } from "@src/core/services/job-queue/job-queue.service";
import { CancelAbandonedAuthentication } from "./cancel-abandoned-authentication.job";

@singleton()
export class CancelAbandonedAuthenticationHandler implements JobHandler<CancelAbandonedAuthentication> {
  readonly accepts = CancelAbandonedAuthentication;

  constructor(private readonly stripeTransactionService: StripeTransactionService) {}

  requiresPermission(): JobPermissions {
    return [];
  }

  async handle({ transactionId }: JobPayload<CancelAbandonedAuthentication>): Promise<void> {
    await this.stripeTransactionService.cancelAbandonedAuthentication(transactionId);
  }
}
