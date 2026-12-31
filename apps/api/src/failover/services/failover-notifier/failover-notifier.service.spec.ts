import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { JobQueueService } from "@src/core";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { DeploymentContactsService } from "@src/deployment/services/deployment-contacts/deployment-contacts.service";
import type { DnsChange } from "@src/failover/model-schemas";
import { FailoverNotifierService } from "./failover-notifier.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createDeploymentFailover } from "@test/seeders/deployment-failover.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const DNS_CHANGE: DnsChange = { domain: "a.example.com", service: "web", toHost: "x.new.net", state: "manual", reason: "no_record" };

describe(FailoverNotifierService.name, () => {
  it("queues one email per person who hears about the deployment", async () => {
    const { service, jobQueueService, contactsService, settingRepository, wallet, failover } = setup({ name: "my app", contacts: ["user-1", "user-2"] });

    await service.notify(failover, "moved", [DNS_CHANGE]);

    expect(contactsService.findFor).toHaveBeenCalledWith({ wallet, filingUserId: failover.userId });
    expect(settingRepository.findOneOfWallet).toHaveBeenCalledWith({ userId: null, organizationId: failover.organizationId }, failover.dseq);
    expect(jobQueueService.enqueue.mock.calls.map(([job, options]) => [job.data, options])).toEqual(
      ["user-1", "user-2"].map(userId => [
        {
          template: "deploymentFailover",
          userId,
          vars: {
            failoverId: failover.id,
            notice: "moved",
            deploymentName: "my app",
            reason: "provider_offline",
            dnsChanges: [{ domain: "a.example.com", toHost: "x.new.net", state: "manual" }],
            deploymentUrl: `https://console.example.com/deployments/${failover.dseq}?org=${failover.organizationId}`
          }
        },
        { singletonKey: `notification.deploymentFailover.${failover.id}.${userId}` }
      ])
    );
  });

  it("names a deployment without a name by its number", async () => {
    const { service, jobQueueService, failover } = setup({ name: null, contacts: ["user-1"] });

    await service.notify(failover, "no_provider");

    expect(jobQueueService.enqueue.mock.calls[0][0].data).toMatchObject({ vars: { deploymentName: failover.dseq, dnsChanges: [] } });
  });

  it("tells no one when the wallet is gone", async () => {
    const { service, jobQueueService, failover } = setup({ isWalletGone: true, contacts: ["user-1"] });

    await service.notify(failover, "moved");

    expect(jobQueueService.enqueue).not.toHaveBeenCalled();
  });

  function setup(input: { name?: string | null; contacts: string[]; isWalletGone?: boolean }) {
    const failover = createDeploymentFailover({ reason: "provider_offline" });
    const wallet = createUserWallet({ id: failover.walletId });
    const walletRepository = mock<UserWalletRepository>();
    walletRepository.findById.mockImplementation(async id => (input.isWalletGone || id !== failover.walletId ? undefined : wallet));
    const settingRepository = mock<DeploymentSettingRepository>();
    settingRepository.findOneOfWallet.mockResolvedValue(
      mock<NonNullable<Awaited<ReturnType<DeploymentSettingRepository["findOneOfWallet"]>>>>({ name: input.name ?? null })
    );
    const contactsService = mock<DeploymentContactsService>();
    contactsService.findFor.mockResolvedValue(input.contacts.map(id => createUser({ id })));
    const jobQueueService = mock<JobQueueService>();
    const config = mockConfigService<DeploymentConfigService>({ DEPLOY_WEB_BASE_URL: "https://console.example.com" });

    return {
      service: new FailoverNotifierService(walletRepository, settingRepository, contactsService, jobQueueService, config),
      jobQueueService,
      contactsService,
      settingRepository,
      wallet,
      failover
    };
  }
});
