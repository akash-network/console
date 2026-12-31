import { singleton } from "tsyringe";

import type { CloudflareConnectionOutput } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { JobQueueService } from "@src/core";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { NotificationJob } from "@src/notifications/services/notification-handler/notification.handler";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";

@singleton()
export class CloudflareRefusalNotifierService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationMemberRepository: OrganizationMemberRepository,
    private readonly jobQueueService: JobQueueService,
    private readonly config: DeploymentConfigService
  ) {}

  /** Queued in the caller's transaction, so a refusal is never recorded without the email about it. */
  async notify({ id: connectionId, organizationId }: CloudflareConnectionOutput): Promise<void> {
    const [organization, owners] = await Promise.all([
      this.organizationRepository.findById(organizationId),
      this.organizationMemberRepository.findOwners(organizationId)
    ]);
    if (!organization) return;

    const settingsUrl = new URL(organization.type === "personal" ? "/user/settings" : "/organization", this.config.get("DEPLOY_WEB_BASE_URL"));
    settingsUrl.searchParams.set("org", organizationId);

    for (const { id: userId } of owners) {
      await this.jobQueueService.enqueue(
        new NotificationJob({
          template: "cloudflareDisconnected",
          userId,
          vars: { connectionId, organizationName: organization.type === "personal" ? null : organization.name, settingsUrl: settingsUrl.toString() }
        }),
        { singletonKey: `notification.cloudflareDisconnected.${connectionId}.${userId}` }
      );
    }
  }
}
