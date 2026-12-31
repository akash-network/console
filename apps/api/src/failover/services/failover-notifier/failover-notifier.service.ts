import { singleton } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories";
import { JobQueueService } from "@src/core";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { DeploymentContactsService } from "@src/deployment/services/deployment-contacts/deployment-contacts.service";
import type { DnsChange } from "@src/failover/model-schemas";
import type { DeploymentFailoverOutput } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { NotificationJob } from "@src/notifications/services/notification-handler/notification.handler";
import type { DeploymentFailoverNotice } from "@src/notifications/services/notification-templates/deployment-failover-notification";

@singleton()
export class FailoverNotifierService {
  constructor(
    private readonly userWalletRepository: UserWalletRepository,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly deploymentContactsService: DeploymentContactsService,
    private readonly jobQueueService: JobQueueService,
    private readonly config: DeploymentConfigService
  ) {}

  /** Queued in the caller's transaction, so an outcome is never recorded without the email that explains it. */
  async notify(failover: DeploymentFailoverOutput, notice: DeploymentFailoverNotice, dnsChanges: DnsChange[] = []): Promise<void> {
    const { id: failoverId, walletId, organizationId, userId: filingUserId, dseq, reason } = failover;
    const wallet = await this.userWalletRepository.findById(walletId);
    if (!wallet) return;

    const [setting, contacts] = await Promise.all([
      this.deploymentSettingRepository.findOneOfWallet({ userId: null, organizationId }, dseq),
      this.deploymentContactsService.findFor({ wallet, filingUserId })
    ]);

    for (const { id: userId } of contacts) {
      await this.jobQueueService.enqueue(
        new NotificationJob({
          template: "deploymentFailover",
          userId,
          vars: {
            failoverId,
            notice,
            deploymentName: setting?.name || dseq,
            reason,
            dnsChanges: dnsChanges.map(({ domain, toHost, state }) => ({ domain, toHost, state })),
            deploymentUrl: `${this.config.get("DEPLOY_WEB_BASE_URL")}/deployments/${dseq}?org=${encodeURIComponent(organizationId)}`
          }
        }),
        { singletonKey: `notification.deploymentFailover.${failoverId}.${userId}` }
      );
    }
  }
}
