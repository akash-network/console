import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CloudflareConnectionOutput } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import type { JobQueueService } from "@src/core";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { OrganizationMemberRepository } from "@src/organization/repositories/organization-member/organization-member.repository";
import { CloudflareRefusalNotifierService } from "./cloudflare-refusal-notifier.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createUser } from "@test/seeders/user.seeder";

describe(CloudflareRefusalNotifierService.name, () => {
  it("emails every owner of a team once per connection, linking to the team's settings", async () => {
    const { service, jobQueue, connection } = setup({ type: "team" });

    await service.notify(connection);

    expect(jobQueue.enqueue.mock.calls).toEqual(
      ["owner-1", "owner-2"].map(userId => [
        expect.objectContaining({
          data: {
            template: "cloudflareDisconnected",
            userId,
            vars: { connectionId: "connection-1", organizationName: "Acme", settingsUrl: "https://console.example.com/organization?org=org-1" }
          }
        }),
        { singletonKey: `notification.cloudflareDisconnected.connection-1.${userId}` }
      ])
    );
  });

  it("links to the profile for a personal organization, which has no name to show", async () => {
    const { service, jobQueue, connection } = setup({ type: "personal" });

    await service.notify(connection);

    expect(jobQueue.enqueue.mock.calls[0][0].data).toMatchObject({
      vars: { organizationName: null, settingsUrl: "https://console.example.com/user/settings?org=org-1" }
    });
  });

  it("emails nobody about an organization that is gone", async () => {
    const { service, jobQueue, connection, organizations } = setup({ type: "team" });
    organizations.findById.mockResolvedValue(undefined);

    await service.notify(connection);

    expect(jobQueue.enqueue).not.toHaveBeenCalled();
  });

  function setup({ type }: { type: OrganizationOutput["type"] }) {
    const organizations = mock<OrganizationRepository>();
    organizations.findById.mockResolvedValue(mock<OrganizationOutput>({ id: "org-1", name: "Acme", type }));
    const members = mock<OrganizationMemberRepository>();
    members.findOwners.mockResolvedValue([createUser({ id: "owner-1" }), createUser({ id: "owner-2" })]);
    const jobQueue = mock<JobQueueService>();
    const config = mockConfigService<DeploymentConfigService>({ DEPLOY_WEB_BASE_URL: "https://console.example.com" });
    const service = new CloudflareRefusalNotifierService(organizations, members, jobQueue, config);
    const connection = mock<CloudflareConnectionOutput>({ id: "connection-1", organizationId: "org-1" });

    return { service, jobQueue, organizations, connection };
  }
});
