import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type { UserWalletOutput } from "@src/billing/repositories";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { CloudflareDnsService } from "@src/cloudflare/services/cloudflare-dns/cloudflare-dns.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentSettingRepository, DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import type { UserOutput } from "@src/user/repositories";
import { DeploymentFailoverService } from "./deployment-failover.service";

import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

type WalletOverrides = Pick<Partial<UserWalletOutput>, "isTrialing" | "reservationId">;

const DSEQ = "1234567";

const INELIGIBLE_CASES: { eligibility: string; status: number; wallet?: WalletOverrides; setting?: Partial<DeploymentSettingsOutput> }[] = [
  { eligibility: "trial", status: 402, wallet: { isTrialing: true } },
  { eligibility: "reservation", status: 409, wallet: { reservationId: faker.string.uuid() } },
  { eligibility: "closed", status: 409, setting: { closed: true } },
  { eligibility: "no_definition", status: 409, setting: { sdl: null } }
];

describe(DeploymentFailoverService.name, () => {
  describe("get", () => {
    it("returns the switch of an eligible deployment", async () => {
      const { service, repository, wallet } = setup({ setting: { failoverEnabled: true } });

      expect(await service.get(DSEQ)).toMatchObject({ isEnabled: true, eligibility: "eligible" });
      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "read");
      expect(repository.findOneOfWallet).toHaveBeenCalledWith(wallet, DSEQ);
    });

    it.each(INELIGIBLE_CASES)("says why a deployment is not eligible: $eligibility", async ({ eligibility, wallet, setting }) => {
      const { service } = setup({ wallet, setting });

      expect(await service.get(DSEQ)).toMatchObject({ isEnabled: false, eligibility });
    });

    it("says which of the app's domains Console can update and whether a move leaves data behind", async () => {
      const { service, cloudflareDnsService, setting } = setup({ setting: { sdl: sdlWith({ isPersistent: true }) } });
      cloudflareDnsService.findUpdatable.mockResolvedValue(new Set(["a.example.com"]));

      expect(await service.get(DSEQ)).toMatchObject({
        storesData: true,
        domains: [
          { domain: "a.example.com", isUpdatedByConsole: true },
          { domain: "b.example.org", isUpdatedByConsole: false }
        ]
      });
      expect(cloudflareDnsService.findUpdatable).toHaveBeenCalledWith(setting.organizationId, ["a.example.com", "b.example.org"]);
    });

    it("says a move leaves nothing behind when the app stores nothing", async () => {
      const { service } = setup({ setting: { sdl: sdlWith({ isPersistent: false }) } });

      expect(await service.get(DSEQ)).toMatchObject({ storesData: false });
    });

    it("names no domains or data for a deployment without a definition", async () => {
      const { service } = setup({ setting: { sdl: null } });

      expect(await service.get(DSEQ)).toMatchObject({ storesData: false, domains: [] });
    });

    it("answers not found for a deployment the caller can't read", async () => {
      const { service } = setup({ isMissing: true });

      await expect(service.get(DSEQ)).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
    });
  });

  describe("update", () => {
    it("turns failover on for an eligible deployment and records who did it", async () => {
      const { service, repository, logger, setting, user } = setup();

      expect(await service.update(DSEQ, true)).toMatchObject({ isEnabled: true, eligibility: "eligible" });
      expect(repository.accessibleBy.mock.calls.map(([, action]) => action)).toEqual(["update", "update"]);
      expect(repository.updateBy).toHaveBeenCalledWith({ id: setting.id }, { failoverEnabled: true }, { returning: true });
      expect(logger.info).toHaveBeenCalledWith({
        event: "DEPLOYMENT_FAILOVER_CHANGED",
        dseq: DSEQ,
        userId: user.id,
        organizationId: setting.organizationId,
        isEnabled: true
      });
    });

    it.each(INELIGIBLE_CASES)("refuses to turn failover on: $eligibility", async ({ eligibility, status, wallet, setting }) => {
      const { service, repository } = setup({ wallet, setting });

      await expect(service.update(DSEQ, true)).rejects.toMatchObject({
        status,
        errorCode: "failover_unavailable",
        data: { eligibility },
        message: expect.stringMatching(/\w+/)
      });
      expect(repository.updateBy).not.toHaveBeenCalled();
    });

    it.each(INELIGIBLE_CASES)("still turns failover off: $eligibility", async ({ eligibility, wallet, setting }) => {
      const { service } = setup({ wallet, setting: { ...setting, failoverEnabled: true } });

      expect(await service.update(DSEQ, false)).toMatchObject({ isEnabled: false, eligibility });
    });

    it("answers not found for a deployment the caller can't update", async () => {
      const { service, repository } = setup({ isMissing: true });

      await expect(service.update(DSEQ, true)).rejects.toMatchObject({ status: 404 });
      expect(repository.updateBy).not.toHaveBeenCalled();
    });

    it("answers not found for a deployment another of the organization's wallets owns, such as a reservation's", async () => {
      const { service, repository } = setup({ isOwnedByAnotherWallet: true });

      await expect(service.get(DSEQ)).rejects.toMatchObject({ status: 404 });
      await expect(service.update(DSEQ, true)).rejects.toMatchObject({ status: 404 });
      expect(repository.updateBy).not.toHaveBeenCalled();
    });

    it("answers not found for a deployment that is also filed in a project the caller can't reach", async () => {
      const { service, repository, signerService, wallet } = setup({ isOutsideProjectScope: true });

      await expect(service.get(DSEQ)).rejects.toMatchObject({ status: 404 });
      await expect(service.update(DSEQ, true)).rejects.toMatchObject({ status: 404 });
      await expect(service.update(DSEQ, false)).rejects.toMatchObject({ status: 404 });
      expect(signerService.isDeploymentInProjectScope.mock.calls).toEqual([
        [wallet, DSEQ, "read"],
        [wallet, DSEQ, "update"],
        [wallet, DSEQ, "update"]
      ]);
      expect(repository.updateBy).not.toHaveBeenCalled();
    });

    it("turns failover off without asking the chain", async () => {
      const { service, deploymentReaderService } = setup({ setting: { failoverEnabled: true } });
      deploymentReaderService.findListedByOwnerAndDseq.mockRejectedValue(new Error("chain is down"));

      expect(await service.update(DSEQ, false)).toMatchObject({ isEnabled: false, eligibility: "eligible" });
    });

    it("answers not found when the deployment is gone by the time it is written", async () => {
      const { service, repository, logger } = setup();
      repository.updateBy.mockResolvedValue(undefined);

      await expect(service.update(DSEQ, true)).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
      expect(logger.info).not.toHaveBeenCalled();
    });
  });

  describe("findOwned", () => {
    it.each(["read", "update"] as const)("finds the deployment with its leases through what the caller may %s", async action => {
      const { service, repository, walletReaderService, wallet, setting, leases } = setup();

      expect(await service.findOwned(DSEQ, action)).toEqual({ wallet, setting, leases });
      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), action);
      expect(walletReaderService.getReadableWalletByUserId).toHaveBeenCalledTimes(action === "read" ? 1 : 0);
      expect(walletReaderService.getWalletByUserId).toHaveBeenCalledTimes(action === "update" ? 1 : 0);
    });
  });

  function sdlWith({ isPersistent }: { isPersistent: boolean }) {
    return JSON.stringify({
      services: { web: { image: "nginx", expose: [{ port: 80, accept: ["a.example.com", "b.example.org"] }] } },
      profiles: { compute: { web: { resources: { storage: { size: "1Gi", attributes: { persistent: isPersistent } } } } } },
      deployment: { web: { dcloud: { profile: "web", count: 1 } } }
    });
  }

  function setup(
    input: {
      wallet?: WalletOverrides;
      setting?: Partial<DeploymentSettingsOutput>;
      isMissing?: boolean;
      isOwnedByAnotherWallet?: boolean;
      isOutsideProjectScope?: boolean;
    } = {}
  ) {
    const user = mock<UserOutput>({ id: faker.string.uuid() });
    const wallet = createInitializedUserWallet({ isTrialing: false, ...input.wallet });
    const setting = mock<DeploymentSettingsOutput>({
      id: faker.string.uuid(),
      organizationId: faker.string.uuid(),
      dseq: DSEQ,
      closed: false,
      sdl: "version: '2.0'",
      failoverEnabled: false,
      ...input.setting
    });
    const walletReaderService = mock<WalletReaderService>();
    walletReaderService.getReadableWalletByUserId.mockResolvedValue(wallet);
    walletReaderService.getWalletByUserId.mockResolvedValue(wallet);
    const repository = mock<DeploymentSettingRepository>();
    repository.accessibleBy.mockReturnValue(repository);
    repository.findOneOfWallet.mockResolvedValue(input.isMissing ? undefined : setting);
    repository.updateBy.mockImplementation(async (_query, changes) => ({ ...setting, ...changes }) as never);
    const leases = [createLeaseApiResponse({ owner: wallet.address, dseq: DSEQ }).lease];
    const deploymentReaderService = mock<DeploymentReaderService>();
    deploymentReaderService.findListedByOwnerAndDseq.mockImplementation(async (owner, dseq) =>
      owner === wallet.address && dseq === DSEQ && !input.isOwnedByAnotherWallet
        ? mock<NonNullable<Awaited<ReturnType<DeploymentReaderService["findListedByOwnerAndDseq"]>>>>({ leases })
        : null
    );
    const signerService = mock<ManagedSignerService>();
    signerService.isDeploymentInProjectScope.mockResolvedValue(!input.isOutsideProjectScope);
    const authService = mock<AuthService>({ currentUser: user, ability: mock<AuthService["ability"]>() });
    const logger = mock<ReturnType<CreateLogger>>();
    const cloudflareDnsService = mock<CloudflareDnsService>();
    cloudflareDnsService.findUpdatable.mockResolvedValue(new Set());
    const service = new DeploymentFailoverService(
      walletReaderService,
      repository,
      deploymentReaderService,
      signerService,
      cloudflareDnsService,
      authService,
      () => logger
    );

    return { service, repository, walletReaderService, deploymentReaderService, signerService, cloudflareDnsService, logger, setting, leases, wallet, user };
  }
});
