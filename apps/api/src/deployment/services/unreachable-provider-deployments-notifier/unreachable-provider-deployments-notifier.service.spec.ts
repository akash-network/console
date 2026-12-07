import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { CreateLogger } from "@src/core";
import type { DeploymentSettingRepository, DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { ActiveLeaseOnProvider, LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { DeploymentContactsService } from "@src/deployment/services/deployment-contacts/deployment-contacts.service";
import type { ProviderOutage, ProviderOutagesHttpService } from "@src/deployment/services/provider-outages-http/provider-outages-http.service";
import type { NotificationService } from "@src/notifications/services/notification/notification.service";
import type { UserOutput } from "@src/user/repositories";
import { UnreachableProviderDeploymentsNotifierService } from "./unreachable-provider-deployments-notifier.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const NOTIFY_AFTER_DAYS = 3;
const CLOSE_AFTER_DAYS = 14;
const DEPLOY_WEB_BASE_URL = "https://console.akash.network";
const OWNER = "akash1owner";
const DSEQ = "1784768430632";
const WALLET_ORGANIZATION_ID = "5f0c3e9a-3c1b-4f62-9a57-3f2d8c1e7b40";
const ORPHANED_SETTING_ID = "9a1d4b7e-2c5f-4e8a-b3d6-7f0e1c2a5b84";
const DARK_PROVIDER = "akash1dark";
const HEALTHY_PROVIDER = "akash1healthy";
const DOWN_SINCE = "2026-07-24T00:00:00.000Z";
const LONGER_OUTAGE_SINCE = "2026-07-01T00:00:00.000Z";

describe(UnreachableProviderDeploymentsNotifierService.name, () => {
  it("asks for outages at least the configured number of days old", async () => {
    const { service, providerOutagesHttpService } = setup({});

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(providerOutagesHttpService.findOutagesOlderThanDays).toHaveBeenCalledWith(NOTIFY_AFTER_DAYS);
  });

  it("emails the owner naming the deployment, the host and where to close it", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          description: expect.stringContaining(DSEQ)
        })
      })
    );
    const [{ payload }] = notificationService.createNotification.mock.calls[0];
    expect(payload.description).toContain("<strong>dark</strong>");
    expect(payload.actions).toEqual([{ label: "Close the deployment", url: `${DEPLOY_WEB_BASE_URL}/deployments/${DSEQ}` }]);
  });

  it("claims the outage before sending so a repeat sweep cannot email twice", async () => {
    const { service, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentSettingRepository.claimProviderUnreachableNotification).toHaveBeenCalledWith({
      userId: "user-1",
      dseq: DSEQ,
      organizationId: WALLET_ORGANIZATION_ID,
      downSinceMarker: DOWN_SINCE
    });
  });

  it("warns about a deployment as soon as one of its leases is dark", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({}), aLease({ providerAddress: HEALTHY_PROVIDER })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).toHaveBeenCalledTimes(1);
  });

  it("tells the owner how long the deployment has before it is closed for them", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    const [{ payload }] = notificationService.createNotification.mock.calls[0];
    expect(payload.description).toContain(`${CLOSE_AFTER_DAYS} days`);
  });

  it("reports the longest of several outages so the age names the real problem", async () => {
    const { service, deploymentSettingRepository } = setup({
      outages: [anOutage({}), anOutage({ provider: HEALTHY_PROVIDER, hostUri: "https://other:8443", startedAt: LONGER_OUTAGE_SINCE })],
      leases: [aLease({}), aLease({ providerAddress: HEALTHY_PROVIDER })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentSettingRepository.claimProviderUnreachableNotification).toHaveBeenCalledWith(
      expect.objectContaining({ downSinceMarker: LONGER_OUTAGE_SINCE })
    );
  });

  it("leaves self-custody deployments alone", async () => {
    const { service, notificationService, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      wallet: null
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).not.toHaveBeenCalled();
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).not.toHaveBeenCalled();
  });

  it("does not claim an outage for an owner with no email to send to", async () => {
    const { service, notificationService, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      recipients: [mock<UserOutput>({ id: "user-1", email: null })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).not.toHaveBeenCalled();
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).not.toHaveBeenCalled();
  });

  it("asks who hears about a team deployment with the member who filed it", async () => {
    const { service, deploymentContactsService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      teamWallet: true,
      setting: mock<DeploymentSettingsOutput>({ userId: "member-2", providerUnreachableNotifiedFor: null })
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentContactsService.findFor).toHaveBeenCalledWith({
      wallet: expect.objectContaining({ userId: null, organizationId: WALLET_ORGANIZATION_ID }),
      filingUserId: "member-2"
    });
  });

  it("claims the outage on the filer's record while emailing each of the team's owners in their place", async () => {
    const { service, deploymentSettingRepository, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      teamWallet: true,
      setting: mock<DeploymentSettingsOutput>({ userId: "member-2", providerUnreachableNotifiedFor: null }),
      recipients: [mock<UserOutput>({ id: "owner-1", email: "owner-1@example.com" }), mock<UserOutput>({ id: "owner-2", email: "owner-2@example.com" })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentSettingRepository.claimProviderUnreachableNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: "member-2" }));
    expect(notificationService.createNotification).toHaveBeenCalledTimes(2);
    expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "owner-1", email: "owner-1@example.com" } }));
    expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "owner-2", email: "owner-2@example.com" } }));
  });

  it("claims the outage on the team's record and emails its owners when the filer has deleted their account", async () => {
    const { service, deploymentContactsService, deploymentSettingRepository, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      teamWallet: true,
      setting: mock<DeploymentSettingsOutput>({ id: ORPHANED_SETTING_ID, userId: null, providerUnreachableNotifiedFor: null }),
      recipients: [mock<UserOutput>({ id: "owner-1", email: "owner-1@example.com" }), mock<UserOutput>({ id: "owner-2", email: "owner-2@example.com" })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentContactsService.findFor).toHaveBeenCalledWith({ wallet: expect.objectContaining({ userId: null }), filingUserId: null });
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).toHaveBeenCalledWith({
      orphanId: ORPHANED_SETTING_ID,
      downSinceMarker: DOWN_SINCE
    });
    expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "owner-1", email: "owner-1@example.com" } }));
    expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "owner-2", email: "owner-2@example.com" } }));
  });

  it("gives back the claim on the team's record when the email to its owners is rejected", async () => {
    const { service, deploymentSettingRepository, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      teamWallet: true,
      setting: mock<DeploymentSettingsOutput>({ id: ORPHANED_SETTING_ID, userId: null, providerUnreachableNotifiedFor: null })
    });
    notificationService.createNotification.mockRejectedValue(new Error("notifications is down"));

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(deploymentSettingRepository.releaseProviderUnreachableClaim).toHaveBeenCalledWith({ orphanId: ORPHANED_SETTING_ID, downSinceMarker: DOWN_SINCE });
  });

  it("emails only the people who have an address to send to", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      recipients: [mock<UserOutput>({ id: "owner-1", email: null }), mock<UserOutput>({ id: "owner-2", email: "owner-2@example.com" })]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).toHaveBeenCalledTimes(1);
    expect(notificationService.createNotification).toHaveBeenCalledWith(expect.objectContaining({ user: { id: "owner-2", email: "owner-2@example.com" } }));
  });

  it("tells nobody about a team deployment no member filed", async () => {
    const { service, deploymentContactsService, deploymentSettingRepository, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      teamWallet: true
    });

    const result = await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(result.ok).toBe(true);
    expect(deploymentContactsService.findFor).not.toHaveBeenCalled();
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).not.toHaveBeenCalled();
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("skips an outage already reported for this deployment without touching the claim", async () => {
    const { service, notificationService, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      setting: mock<DeploymentSettingsOutput>({ providerUnreachableNotifiedFor: new Date(DOWN_SINCE) })
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).not.toHaveBeenCalled();
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).not.toHaveBeenCalled();
  });

  it("sends nothing on a dry run", async () => {
    const { service, notificationService, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})]
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: true });

    expect(notificationService.createNotification).not.toHaveBeenCalled();
    expect(deploymentSettingRepository.claimProviderUnreachableNotification).not.toHaveBeenCalled();
  });

  it("sends nothing when another pass took the claim first", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({})],
      claimed: false
    });

    await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  it("gives the claim back and reports the failure when the email is rejected", async () => {
    const { service, notificationService, deploymentSettingRepository } = setup({
      outages: [anOutage({})],
      leases: [aLease({})]
    });
    notificationService.createNotification.mockRejectedValue(new Error("notifications is down"));

    const result = await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(result.err).toBe(true);
    expect(deploymentSettingRepository.releaseProviderUnreachableClaim).toHaveBeenCalledWith({
      userId: "user-1",
      dseq: DSEQ,
      organizationId: WALLET_ORGANIZATION_ID,
      downSinceMarker: DOWN_SINCE
    });
  });

  it("keeps warning the other owners after one email fails", async () => {
    const { service, notificationService } = setup({
      outages: [anOutage({})],
      leases: [aLease({}), aLease({ owner: "akash1other", dseq: "999" })]
    });
    notificationService.createNotification.mockRejectedValueOnce(new Error("notifications is down"));

    const result = await service.notifyUnreachableProviderDeployments({ dryRun: false });

    expect(notificationService.createNotification).toHaveBeenCalledTimes(2);
    expect(result.err).toBe(true);
  });

  it("does nothing at all when the outage record cannot be trusted", async () => {
    const { service, providerOutagesHttpService, leaseRepository, notificationService } = setup({});
    providerOutagesHttpService.findOutagesOlderThanDays.mockRejectedValue(new Error("stale"));

    await expect(service.notifyUnreachableProviderDeployments({ dryRun: false })).rejects.toThrow("stale");
    expect(leaseRepository.findActiveLeasesOfDeploymentsOnProviders).not.toHaveBeenCalled();
    expect(notificationService.createNotification).not.toHaveBeenCalled();
  });

  function setup(input: {
    outages?: ProviderOutage[];
    leases?: ActiveLeaseOnProvider[];
    wallet?: null;
    teamWallet?: boolean;
    recipients?: UserOutput[];
    setting?: DeploymentSettingsOutput;
    claimed?: boolean;
  }) {
    const providerOutagesHttpService = mock<ProviderOutagesHttpService>();
    providerOutagesHttpService.findOutagesOlderThanDays.mockResolvedValue(input.outages ?? []);

    const leaseRepository = mock<LeaseRepository>();
    leaseRepository.findActiveLeasesOfDeploymentsOnProviders.mockResolvedValue(input.leases ?? []);

    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findByAddresses.mockImplementation(async addresses =>
      input.wallet === null
        ? []
        : addresses.map(address => mock<UserWalletOutput>({ userId: input.teamWallet ? null : "user-1", organizationId: WALLET_ORGANIZATION_ID, address }))
    );

    const deploymentSettingRepository = mock<DeploymentSettingRepository>();
    deploymentSettingRepository.findOneOfWallet.mockResolvedValue(input.setting);
    deploymentSettingRepository.claimProviderUnreachableNotification.mockResolvedValue(input.claimed ?? true);

    const deploymentContactsService = mock<DeploymentContactsService>();
    deploymentContactsService.findFor.mockResolvedValue(input.recipients ?? [mock<UserOutput>({ id: "user-1", email: "owner@example.com" })]);

    const notificationService = mock<NotificationService>();
    const config = mockConfigService<DeploymentConfigService>({
      PROVIDER_UNREACHABLE_NOTIFY_AFTER_DAYS: NOTIFY_AFTER_DAYS,
      PROVIDER_UNREACHABLE_CLOSE_AFTER_DAYS: CLOSE_AFTER_DAYS,
      DEPLOY_WEB_BASE_URL
    });
    const createLogger = vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>());

    const service = new UnreachableProviderDeploymentsNotifierService(
      providerOutagesHttpService,
      leaseRepository,
      userWalletRepository,
      deploymentSettingRepository,
      deploymentContactsService,
      notificationService,
      config,
      createLogger
    );

    return {
      service,
      providerOutagesHttpService,
      leaseRepository,
      userWalletRepository,
      deploymentSettingRepository,
      deploymentContactsService,
      notificationService
    };
  }
});

function anOutage(overrides: Partial<ProviderOutage>): ProviderOutage {
  return {
    provider: overrides.provider ?? DARK_PROVIDER,
    hostUri: overrides.hostUri ?? "https://dark:8443",
    startedAt: overrides.startedAt ?? DOWN_SINCE
  };
}

function aLease(overrides: Partial<ActiveLeaseOnProvider>): ActiveLeaseOnProvider {
  return {
    owner: overrides.owner ?? OWNER,
    dseq: overrides.dseq ?? DSEQ,
    providerAddress: overrides.providerAddress ?? DARK_PROVIDER
  };
}
