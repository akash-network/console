import type { DeploymentHttpService, DeploymentListResponse, LeaseHttpService } from "@akashnetwork/http-sdk";
import { AxiosError } from "axios";
import { ConnectionError } from "sequelize";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type { PersonalWallet } from "@src/billing/repositories";
import type { UserWalletSeedMoveRepository } from "@src/billing/repositories/user-wallet-seed-move/user-wallet-seed-move.repository";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentRepository } from "@src/deployment/repositories/deployment/deployment.repository";
import type {
  DeploymentSettingRepository,
  DeploymentSettingsOutput,
  ListedDeploymentSetting
} from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import type { DeploymentArchiveReaderService } from "@src/deployment/services/deployment-archive-reader/deployment-archive-reader.service";
import {
  type FallbackDeploymentReaderService,
  UNKNOWN_DB_PLACEHOLDER
} from "@src/deployment/services/fallback-deployment-reader/fallback-deployment-reader.service";
import type { FallbackLeaseReaderService } from "@src/deployment/services/fallback-lease-reader/fallback-lease-reader.service";
import type { LeaseGpusByLease, LeaseGpuService } from "@src/deployment/services/lease-gpu/lease-gpu.service";
import type { MessageService } from "@src/deployment/services/message-service/message.service";
import type { ProviderService } from "@src/provider/services/provider/provider.service";
import type { ProviderList } from "@src/types/provider";
import { DeploymentReaderService, MAX_SEARCHABLE_DEPLOYMENTS } from "./deployment-reader.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createDeploymentInfoGroupSeed, createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createDeploymentListResponseSeed } from "@test/seeders/deployment-list-response.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

const NOT_FOUND_ON_CHAIN = { code: 5, message: "deployment not found", details: [] };

describe(DeploymentReaderService.name, () => {
  describe("findByUserIdAndDseq", () => {
    it("answers not found before asking the chain anything when the caller's projects do not reach the deployment", async () => {
      const { service, signerService, deploymentHttpService, scopedDeploymentSettingRepository, wallet } = setup({ inProjectScope: false });

      await expect(service.findByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 404, message: "Deployment not found" });

      expect(signerService.isDeploymentInProjectScope).toHaveBeenCalledWith(wallet, "12345", "read");
      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
      expect(scopedDeploymentSettingRepository.findOneOfWallet).not.toHaveBeenCalled();
    });

    it("reads a deployment the wallet made on an address it left, asking no provider for a lease status", async () => {
      const wallet = createInitializedUserWallet();
      const addressLeft = createAkashAddress();
      const deploymentInfo = createDeploymentInfoSeed({ owner: addressLeft, dseq: "12345", state: "closed" });
      const lease = createLeaseApiResponse({ owner: addressLeft, dseq: "12345", state: "active" });
      const { service, deploymentHttpService, leaseHttpService, providerService, userWalletSeedMoveRepository } = setup({
        wallet,
        addressesLeft: [createAkashAddress(), addressLeft],
        leases: [lease]
      });
      deploymentHttpService.findByOwnerAndDseq.mockImplementation(async owner => (owner === addressLeft ? deploymentInfo : NOT_FOUND_ON_CHAIN));

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result).toMatchObject({
        deployment: deploymentInfo.deployment,
        escrow_account: deploymentInfo.escrow_account,
        leases: [{ ...lease.lease, status: null }],
        name: null
      });
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).toHaveBeenCalledWith(wallet);
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: addressLeft, dseq: "12345" });
      expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
    });

    it("answers not found for a deployment on none of the addresses the wallet has had", async () => {
      const { service, deploymentHttpService, wallet } = setup({ addressesLeft: [createAkashAddress()] });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(NOT_FOUND_ON_CHAIN);

      await expect(service.findByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
      expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledTimes(2);
    });

    it("does not look on the addresses the wallet left when the one it has holds the deployment", async () => {
      const { service, userWalletSeedMoveRepository, wallet } = setup({ addressesLeft: [createAkashAddress()] });

      await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
    });

    it("fails rather than looking on another address when the chain refuses the read for another reason", async () => {
      const { service, deploymentHttpService, userWalletSeedMoveRepository, wallet } = setup({ addressesLeft: [createAkashAddress()] });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 13, message: "internal", details: [] });

      await expect(service.findByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 500 });
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
    });

    it("fails when an address the wallet left cannot be read, rather than answering not found", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService } = setup({ wallet, addressesLeft: [createAkashAddress()] });
      deploymentHttpService.findByOwnerAndDseq.mockImplementation(async owner =>
        owner === wallet.address ? NOT_FOUND_ON_CHAIN : { code: 13, message: "internal", details: [] }
      );

      await expect(service.findByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 500 });
    });

    it("returns what the console recorded alongside the deployment", async () => {
      const { service, wallet } = setup({ recorded: { sdl: "version: '2.0'", manifestVersion: "BAUG" } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.consoleSettings).toEqual({ sdl: "version: '2.0'", definition: { version: "2.0" }, manifestVersion: "BAUG", templateId: null });
    });

    it("returns the recorded sdl as JSON too, its secret references and all", async () => {
      const sdl = ['version: "2.0"', "services:", "  web:", "    image: nginx", "    env:", "      - API_KEY=ac-secret://API_KEY", ""].join("\n");
      const { service, wallet } = setup({ recorded: { sdl, manifestVersion: "BAUG" } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.consoleSettings?.definition).toEqual({ version: "2.0", services: { web: { image: "nginx", env: ["API_KEY=ac-secret://API_KEY"] } } });
    });

    it("returns the template the deployment was created from", async () => {
      const { service, wallet } = setup({ recorded: { sdl: "version: '2.0'", manifestVersion: "BAUG", templateId: "akash-network-awesome-akash-sdxl" } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.consoleSettings).toMatchObject({ templateId: "akash-network-awesome-akash-sdxl" });
    });

    it("attaches the gpus the console read and the gpus the lease's bid offered to the lease they describe", async () => {
      const lease = createLeaseApiResponse({ dseq: "12345", state: "active" });
      const { id } = lease.lease;
      const detectedGpus = { services: [{ service: "web", gpus: [] }], driverVersion: "550.54.15", detectedAt: "2026-09-21T10:00:00.000Z" };
      const offeredGpus = { gpus: [], recordedAt: "2026-09-21T09:00:00.000Z" };
      const { service, wallet } = setup({
        leases: [lease],
        leaseGpus: new Map([["12345", new Map([[`${id.gseq}/${id.oseq}/${id.provider}`, { detectedGpus, offeredGpus }]])]])
      });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.leases[0]).toMatchObject({ detectedGpus, offeredGpus });
    });

    it("leaves a lease the console recorded nothing for without either field at all", async () => {
      const { service, wallet } = setup({ leases: [createLeaseApiResponse({ dseq: "12345", state: "active" })] });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.leases[0]).not.toHaveProperty("detectedGpus");
      expect(result.leases[0]).not.toHaveProperty("offeredGpus");
    });

    it("attaches an offer alone to a lease the probe has not read", async () => {
      const lease = createLeaseApiResponse({ dseq: "12345", state: "active" });
      const { id } = lease.lease;
      const offeredGpus = { gpus: [], recordedAt: "2026-09-21T09:00:00.000Z" };
      const { service, wallet } = setup({
        leases: [lease],
        leaseGpus: new Map([["12345", new Map([[`${id.gseq}/${id.oseq}/${id.provider}`, { offeredGpus }]])]])
      });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.leases[0]).toMatchObject({ offeredGpus });
      expect(result.leases[0]).not.toHaveProperty("detectedGpus");
    });

    it("returns no console settings when nothing was recorded for the deployment", async () => {
      const { service, wallet } = setup({ recorded: null });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.consoleSettings).toBeNull();
    });

    it("returns no console settings for a settings row that carries no sdl", async () => {
      const { service, wallet } = setup({ recorded: { sdl: null, manifestVersion: null } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.consoleSettings).toBeNull();
    });

    it("returns the name the console recorded for the deployment", async () => {
      const { service, wallet } = setup({ recorded: { sdl: "version: '2.0'", manifestVersion: "BAUG", name: "web" } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.name).toBe("web");
    });

    it("returns no name when nothing was recorded for the deployment", async () => {
      const { service, wallet } = setup({ recorded: null });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result.name).toBeNull();
    });

    it("returns the name of a deployment whose sdl was never recorded, which reports no console settings at all", async () => {
      const { service, wallet } = setup({ recorded: { sdl: null, manifestVersion: null, name: "renamed" } });

      const result = await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(result).toMatchObject({ name: "renamed", consoleSettings: null });
    });

    it("reads the name and the console settings from a single settings read", async () => {
      const { service, wallet, scopedDeploymentSettingRepository } = setup();

      await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(scopedDeploymentSettingRepository.findOneOfWallet).toHaveBeenCalledTimes(1);
    });

    it("reads the console settings under the caller's own ability and user id", async () => {
      const { service, wallet, deploymentSettingRepository, scopedDeploymentSettingRepository, authService } = setup();

      await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(authService.ability, "read");
      expect(scopedDeploymentSettingRepository.findOneOfWallet).toHaveBeenCalledWith(wallet, "12345");
    });

    it("reads the console settings without waiting for the chain to answer", async () => {
      const { service, wallet, deploymentHttpService, scopedDeploymentSettingRepository } = setup();
      const deploymentInfo = createDeploymentInfoSeed();
      let settingsWereReadBeforeTheChainAnswered = false;

      deploymentHttpService.findByOwnerAndDseq.mockImplementation(async () => {
        await Promise.resolve();
        settingsWereReadBeforeTheChainAnswered = scopedDeploymentSettingRepository.findOneOfWallet.mock.calls.length > 0;
        return deploymentInfo;
      });

      await service.findByUserIdAndDseq(wallet.userId, "12345");

      expect(settingsWereReadBeforeTheChainAnswered).toBe(true);
    });
  });

  describe("findByWalletAndDseqWithoutProviderStatus", () => {
    it.each(["active", "reclaiming"])("asks no provider for the status of a %s lease", async state => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state });
      const { service, providerService } = setup({ leases: [lease] });

      await service.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);

      expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
      expect(providerService.toProviderAuth).not.toHaveBeenCalled();
    });

    it("returns every lease with a null status, so a live one is not reported as running", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const leases = [
        createLeaseApiResponse({ owner: wallet.address, dseq, state: "active" }),
        createLeaseApiResponse({ owner: wallet.address, dseq, state: "closed" })
      ];
      const { service, providerService } = setup({ leases });
      providerService.getLeaseStatus.mockResolvedValue(mock<Awaited<ReturnType<ProviderService["getLeaseStatus"]>>>());

      const result = await service.findByWalletAndDseqWithoutProviderStatus(wallet, dseq);

      expect(result.leases).toHaveLength(2);
      expect(result.leases.every(lease => lease.status === null)).toBe(true);
    });

    it("refuses a deployment the chain does not hold, so a write guarded on it still fails", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService } = setup();

      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 5, message: "deployment not found", details: [] });

      await expect(service.findByWalletAndDseqWithoutProviderStatus(wallet, "12345")).rejects.toMatchObject({ status: 404 });
    });

    it("answers any other refusal with a neutral 500 and logs what was refused", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, logger } = setup();

      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 3, message: "rpc error: code = InvalidArgument desc = invalid owner", details: [] });

      await expect(service.findByWalletAndDseqWithoutProviderStatus(wallet, "12345")).rejects.toMatchObject({
        status: 500,
        message: "Deployment could not be read, please retry"
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "DEPLOYMENT_READ_REFUSED",
          dseq: "12345",
          code: 3,
          reason: "rpc error: code = InvalidArgument desc = invalid owner"
        })
      );
    });
  });

  describe("findListedByOwnerAndDseq", () => {
    it("reads the deployment and its leases by the address that owns it", async () => {
      const owner = createAkashAddress();
      const dseq = "12345";
      const deploymentInfo = createDeploymentInfoSeed({ owner, dseq });
      const lease = createLeaseApiResponse({ owner, dseq });
      const { service, deploymentHttpService, leaseHttpService } = setup({ leases: [lease] });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(deploymentInfo);

      const result = await service.findListedByOwnerAndDseq(owner, dseq);

      expect(result).toEqual({
        deployment: { deployment: deploymentInfo.deployment, groups: deploymentInfo.groups, escrow_account: deploymentInfo.escrow_account },
        leases: [lease.lease]
      });
      expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledWith(owner, dseq);
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner, dseq });
    });

    it("answers null for a deployment the chain does not hold", async () => {
      const { service, deploymentHttpService } = setup();
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 5, message: "deployment not found", details: [] });

      await expect(service.findListedByOwnerAndDseq(createAkashAddress(), "12345")).resolves.toBeNull();
    });

    it("fails on any other refusal", async () => {
      const { service, deploymentHttpService } = setup();
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 3, message: "invalid owner", details: [] });

      await expect(service.findListedByOwnerAndDseq(createAkashAddress(), "12345")).rejects.toMatchObject({ status: 500 });
    });

    it("fails on an error that is not an http error", async () => {
      const { service, deploymentHttpService } = setup();
      deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(new Error("unexpected"));

      await expect(service.findListedByOwnerAndDseq(createAkashAddress(), "12345")).rejects.toThrow("unexpected");
    });
  });

  describe("findInfoByUserIdAndDseq", () => {
    it("reads the caller's deployment from the chain without asking for its leases", async () => {
      const { service, deploymentHttpService, leaseHttpService, walletReaderService, wallet } = setup();
      const deploymentInfo = createDeploymentInfoSeed({ owner: wallet.address, dseq: "12345" });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(deploymentInfo);

      const result = await service.findInfoByUserIdAndDseq(wallet.userId, "12345");

      expect(result).toEqual(deploymentInfo);
      expect(walletReaderService.getReadableWalletByUserId).toHaveBeenCalledWith(wallet.userId);
      expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, "12345");
      expect(leaseHttpService.list).not.toHaveBeenCalled();
    });

    it("answers not found before asking the chain when the caller's projects do not reach the deployment", async () => {
      const { service, signerService, deploymentHttpService, wallet } = setup({ inProjectScope: false });

      await expect(service.findInfoByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 404, message: "Deployment not found" });

      expect(signerService.isDeploymentInProjectScope).toHaveBeenCalledWith(wallet, "12345", "read");
      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
    });

    it("answers not found for a deployment the chain does not hold", async () => {
      const { service, deploymentHttpService, wallet } = setup();
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue({ code: 5, message: "deployment not found", details: [] });

      await expect(service.findInfoByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
    });

    it("reads a deployment the wallet made on an address it left", async () => {
      const wallet = createInitializedUserWallet();
      const addressLeft = createAkashAddress();
      const deploymentInfo = createDeploymentInfoSeed({ owner: addressLeft, dseq: "12345", state: "closed" });
      const { service, deploymentHttpService, userWalletSeedMoveRepository } = setup({ wallet, addressesLeft: [addressLeft] });
      deploymentHttpService.findByOwnerAndDseq.mockImplementation(async owner => (owner === addressLeft ? deploymentInfo : NOT_FOUND_ON_CHAIN));

      const result = await service.findInfoByUserIdAndDseq(wallet.userId, "12345");

      expect(result).toEqual(deploymentInfo);
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).toHaveBeenCalledWith(wallet);
    });

    it("answers not found for a deployment on none of the addresses the wallet has had", async () => {
      const { service, deploymentHttpService, wallet } = setup({ addressesLeft: [createAkashAddress()] });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(NOT_FOUND_ON_CHAIN);

      await expect(service.findInfoByUserIdAndDseq(wallet.userId, "12345")).rejects.toMatchObject({ status: 404, message: "Deployment not found" });
      expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledTimes(2);
    });

    it("does not look on the addresses the wallet left when the one it has holds the deployment", async () => {
      const { service, userWalletSeedMoveRepository, wallet } = setup({ addressesLeft: [createAkashAddress()] });

      await service.findInfoByUserIdAndDseq(wallet.userId, "12345");

      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
    });

    it("answers from the database when the chain cannot be reached", async () => {
      const wallet = createInitializedUserWallet();
      const fallbackDeploymentInfo = createDeploymentInfoSeed({ owner: wallet.address, dseq: "12345" });
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({ wallet, fallbackDeploymentInfo });
      deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(createNetworkError("ECONNREFUSED"));

      const result = await service.findInfoByUserIdAndDseq(wallet.userId, "12345");

      expect(result).toEqual(fallbackDeploymentInfo);
      expect(fallbackDeploymentReaderService.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, "12345");
    });
  });

  describe("listLeasesByUserId", () => {
    it("lists the caller's leases with every filter passed to the chain", async () => {
      const wallet = createInitializedUserWallet();
      const provider = createAkashAddress();
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq: "12345" });
      const { service, leaseHttpService } = setup({ wallet, leases: [lease] });

      const result = await service.listLeasesByUserId(wallet.userId, { dseq: "12345", provider, limit: 10 });

      expect(result).toEqual([lease.lease]);
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq: "12345", provider, state: undefined, pagination: { limit: 10 } });
    });

    it("also lists the leases on the addresses the wallet left, after the ones on the address it has", async () => {
      const wallet = createInitializedUserWallet();
      const addressLeft = createAkashAddress();
      const current = createLeaseApiResponse({ owner: wallet.address, dseq: "222" });
      const earlier = createLeaseApiResponse({ owner: addressLeft, dseq: "111", state: "closed" });
      const { service, leaseHttpService, userWalletSeedMoveRepository } = setup({ wallet, addressesLeft: [addressLeft] });
      leaseHttpService.list.mockImplementation(async ({ owner }) => ({
        leases: owner === addressLeft ? [earlier] : [current],
        pagination: { next_key: null, total: "1" }
      }));

      const result = await service.listLeasesByUserId(wallet.userId, { limit: 1 });

      expect(result).toEqual([current.lease, earlier.lease]);
      expect(userWalletSeedMoveRepository.findAddressesLeftBy).toHaveBeenCalledWith(wallet);
      expect(leaseHttpService.list).toHaveBeenCalledTimes(2);
      expect(leaseHttpService.list).toHaveBeenCalledWith({
        owner: addressLeft,
        dseq: undefined,
        provider: undefined,
        state: undefined,
        pagination: { limit: 1 }
      });
    });

    it("reads one page per requested state and joins them", async () => {
      const wallet = createInitializedUserWallet();
      const active = createLeaseApiResponse({ owner: wallet.address, state: "active" });
      const reclaiming = createLeaseApiResponse({ owner: wallet.address, state: "reclaiming" });
      const { service, leaseHttpService } = setup({ wallet });
      leaseHttpService.list.mockImplementation(async ({ state }) => ({
        leases: state === "active" ? [active] : [reclaiming],
        pagination: { next_key: null, total: "1" }
      }));

      const result = await service.listLeasesByUserId(wallet.userId, { state: ["active", "reclaiming"], limit: 1000 });

      expect(result).toEqual([active.lease, reclaiming.lease]);
      expect(leaseHttpService.list).toHaveBeenCalledTimes(2);
      expect(leaseHttpService.list).toHaveBeenCalledWith(expect.objectContaining({ state: "active" }));
      expect(leaseHttpService.list).toHaveBeenCalledWith(expect.objectContaining({ state: "reclaiming" }));
    });

    it("reads a repeated state once", async () => {
      const wallet = createInitializedUserWallet();
      const lease = createLeaseApiResponse({ owner: wallet.address, state: "active" });
      const { service, leaseHttpService } = setup({ wallet, leases: [lease] });

      const result = await service.listLeasesByUserId(wallet.userId, { state: ["active", "active"], limit: 1000 });

      expect(result).toEqual([lease.lease]);
      expect(leaseHttpService.list).toHaveBeenCalledTimes(1);
    });

    it("answers not found without reading leases when the caller's projects do not reach the filtered deployment", async () => {
      const { service, signerService, leaseHttpService, wallet } = setup({ inProjectScope: false });

      await expect(service.listLeasesByUserId(wallet.userId, { dseq: "12345", limit: 1000 })).rejects.toMatchObject({
        status: 404,
        message: "Deployment not found"
      });

      expect(signerService.isDeploymentInProjectScope).toHaveBeenCalledWith(wallet, "12345", "read");
      expect(leaseHttpService.list).not.toHaveBeenCalled();
    });

    it("keeps only the leases of deployments the caller's projects reach when no deployment is filtered", async () => {
      const wallet = createInitializedUserWallet();
      const reachable = createLeaseApiResponse({ owner: wallet.address, dseq: "111" });
      const unreachable = createLeaseApiResponse({ owner: wallet.address, dseq: "222" });
      const secondOfReachable = createLeaseApiResponse({ owner: wallet.address, dseq: "111" });
      const { service, signerService } = setup({ wallet, leases: [reachable, unreachable, secondOfReachable], reachableDseqs: ["111"] });

      const result = await service.listLeasesByUserId(wallet.userId, { limit: 10 });

      expect(result).toEqual([reachable.lease, secondOfReachable.lease]);
      expect(signerService.filterDeploymentsInProjectScope).toHaveBeenCalledWith(wallet, ["111", "222"], "read");
      expect(signerService.isDeploymentInProjectScope).not.toHaveBeenCalled();
    });

    it("answers from the database when the chain cannot be reached", async () => {
      const wallet = createInitializedUserWallet();
      const fallbackLease = createLeaseApiResponse({ owner: wallet.address });
      const { service, leaseHttpService, fallbackLeaseReaderService } = setup({ wallet, fallbackLeases: [fallbackLease] });
      leaseHttpService.list.mockRejectedValue(createNetworkError("ETIMEDOUT"));

      const result = await service.listLeasesByUserId(wallet.userId, { limit: 5 });

      expect(result).toEqual([fallbackLease.lease]);
      expect(fallbackLeaseReaderService.list).toHaveBeenCalledWith({ owner: wallet.address, limit: 5 });
    });
  });

  describe("findWithGroupSpecsByWalletAndDseq", () => {
    it("returns the group specs the chain holds beside the deployment", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const group = createDeploymentInfoGroupSeed({ owner: wallet.address, dseq, name: "dcloud" });
      const { service, deploymentHttpService } = setup();
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(createDeploymentInfoSeed({ owner: wallet.address, dseq, groups: [group] }));

      const result = await service.findWithGroupSpecsByWalletAndDseq(wallet, dseq);

      expect(result.groupSpecs).toEqual([group.group_spec]);
      expect(result.deployment.deployment.id).toEqual({ owner: wallet.address, dseq });
    });

    it("returns no group specs when only the database fallback answered", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const rebuilt = createDeploymentInfoGroupSeed({ owner: wallet.address, dseq, name: UNKNOWN_DB_PLACEHOLDER });
      const { service, deploymentHttpService } = setup({
        fallbackDeploymentInfo: createDeploymentInfoSeed({ owner: wallet.address, dseq, version: UNKNOWN_DB_PLACEHOLDER, groups: [rebuilt] })
      });
      deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(createNetworkError("ECONNRESET"));

      const result = await service.findWithGroupSpecsByWalletAndDseq(wallet, dseq);

      expect(result.groupSpecs).toBeNull();
    });
  });

  describe("findByWalletAndDseq", () => {
    it("falls back to database for deployment data when blockchain node is unreachable", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const deploymentInfo = createDeploymentInfoSeed({ owner: wallet.address, dseq });
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({
        fallbackDeploymentInfo: deploymentInfo
      });

      deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(createNetworkError("ECONNRESET"));
      await service.findByWalletAndDseq(wallet, dseq);

      expect(deploymentHttpService.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, dseq);
      expect(fallbackDeploymentReaderService.findByOwnerAndDseq).toHaveBeenCalledWith(wallet.address, dseq);
    });

    it("falls back to database for lease data when blockchain node is unreachable", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const deploymentInfo = createDeploymentInfoSeed({ owner: wallet.address, dseq });
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state: "active" });
      const { service, leaseHttpService, fallbackLeaseReaderService } = setup({
        fallbackDeploymentInfo: deploymentInfo,
        fallbackLeases: [lease]
      });

      leaseHttpService.list.mockRejectedValue(createNetworkError("ECONNRESET"));

      await service.findByWalletAndDseq(wallet, dseq);

      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq });
      expect(fallbackLeaseReaderService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq });
    });

    it("does not fall back to database for non-network errors", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const { service, fallbackDeploymentReaderService, deploymentHttpService } = setup();

      deploymentHttpService.findByOwnerAndDseq.mockRejectedValue(createHttpError(400));
      await expect(service.findByWalletAndDseq(wallet, dseq)).rejects.toThrow();
      expect(fallbackDeploymentReaderService.findByOwnerAndDseq).not.toHaveBeenCalled();
    });

    it.each(["closed", "insufficient_funds"])("does not ask the provider for the status of a %s lease", async state => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state });
      const { service, providerService } = setup({ leases: [lease] });

      await service.findByWalletAndDseq(wallet, dseq);

      expect(providerService.getLeaseStatus).not.toHaveBeenCalled();
      expect(providerService.toProviderAuth).not.toHaveBeenCalled();
    });

    it("still returns a closed lease, with a null status", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state: "closed" });
      const { service } = setup({ leases: [lease] });

      const result = await service.findByWalletAndDseq(wallet, dseq);

      expect(result.leases).toHaveLength(1);
      expect(result.leases[0]).toMatchObject({ state: "closed", status: null });
    });

    it.each(["active", "reclaiming"])("asks the provider for the status of a %s lease", async state => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state });
      const { service, providerService } = setup({ leases: [lease] });

      await service.findByWalletAndDseq(wallet, dseq);

      expect(providerService.getLeaseStatus).toHaveBeenCalledWith(
        lease.lease.id.provider,
        lease.lease.id.dseq,
        lease.lease.id.gseq,
        lease.lease.id.oseq,
        expect.anything()
      );
    });

    it("returns every lease but only probes the live one", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const activeLease = createLeaseApiResponse({ owner: wallet.address, dseq, state: "active" });
      const leases = [
        activeLease,
        createLeaseApiResponse({ owner: wallet.address, dseq, state: "closed" }),
        createLeaseApiResponse({ owner: wallet.address, dseq, state: "insufficient_funds" })
      ];
      const { service, providerService } = setup({ leases });

      const result = await service.findByWalletAndDseq(wallet, dseq);

      expect(result.leases).toHaveLength(3);
      expect(providerService.getLeaseStatus).toHaveBeenCalledTimes(1);
      expect(providerService.getLeaseStatus).toHaveBeenCalledWith(
        activeLease.lease.id.provider,
        activeLease.lease.id.dseq,
        activeLease.lease.id.gseq,
        activeLease.lease.id.oseq,
        expect.anything()
      );
    });

    it("reports a null status and logs a warning when a live lease's provider fails", async () => {
      const wallet = createInitializedUserWallet();
      const dseq = "12345";
      const lease = createLeaseApiResponse({ owner: wallet.address, dseq, state: "active" });
      const { service, providerService, logger } = setup({ leases: [lease] });

      providerService.getLeaseStatus.mockRejectedValue(createHttpError(503));

      const result = await service.findByWalletAndDseq(wallet, dseq);

      expect(result.leases[0]).toMatchObject({ status: null });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "LEASE_STATUS_FETCH_FAILED",
          provider: lease.lease.id.provider,
          dseq: lease.lease.id.dseq,
          leaseState: "active"
        })
      );
    });
  });

  describe("list", () => {
    it("returns each deployment's name, and null for one the console never named", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "200"], settings: { "100": { name: "web" } } });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments).toMatchObject([{ name: "web" }, { name: null }]);
    });

    it("looks the settings up once for the whole page, under the caller's own ability and user id", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentSettingRepository, scopedDeploymentSettingRepository, authService } = setup({
        wallet,
        listedDseqs: ["100", "200"]
      });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(authService.ability, "read");
      expect(scopedDeploymentSettingRepository.findListedSettings).toHaveBeenCalledTimes(1);
      expect(scopedDeploymentSettingRepository.findListedSettings).toHaveBeenCalledWith({ wallet, dseqs: ["100", "200"] });
    });

    it("gives each listed deployment the leases fetched for that deployment alone", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService } = setup({ wallet, listedDseqs: ["100", "200"] });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments.map(item => item.leases.map(lease => lease.id.dseq))).toEqual([["100"], ["200"]]);
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq: "100" });
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq: "200" });
    });

    it("fails the list rather than reporting a deployment whose lease fetch failed as lease-less", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService } = setup({ wallet, listedDseqs: ["100", "200"] });
      leaseHttpService.list.mockRejectedValue(createHttpError(400));

      await expect(service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 })).rejects.toThrow();
    });

    it("falls back to database for lease data when blockchain node is unreachable", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService, fallbackLeaseReaderService } = setup({ wallet, listedDseqs: ["100"] });
      leaseHttpService.list.mockRejectedValue(createNetworkError("ECONNREFUSED"));
      fallbackLeaseReaderService.list.mockResolvedValue({
        leases: [createLeaseApiResponse({ owner: wallet.address, dseq: "100" })],
        pagination: { next_key: null, total: "1" }
      });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(fallbackLeaseReaderService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq: "100" });
      expect(deployments.map(item => item.leases.map(lease => lease.id.dseq))).toEqual([["100"]]);
    });

    it("reads no settings for a page with no deployments on it", async () => {
      const wallet = createInitializedUserWallet();
      const { service, scopedDeploymentSettingRepository } = setup({ wallet, listedDseqs: [] });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments).toEqual([]);
      expect(scopedDeploymentSettingRepository.findListedSettings).not.toHaveBeenCalled();
    });

    it("falls back to database when blockchain node is unreachable", async () => {
      const deploymentList = createDeploymentListResponseSeed({}, 2);
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({
        wallet,
        fallbackDeploymentList: deploymentList
      });

      deploymentHttpService.findAll.mockRejectedValue(createNetworkError("ECONNRESET"));
      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deploymentHttpService.findAll).toHaveBeenCalled();
      expect(fallbackDeploymentReaderService.findAll).toHaveBeenCalled();
    });

    it("reports another page when the chain hands back a cursor to one", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100"], nextKey: "cursor" });

      const { hasMore } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 1 });

      expect(hasMore).toBe(true);
    });

    it("reports no further page when the chain hands back no cursor, whatever its total claims", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100"], chainTotal: "99" });

      const { hasMore } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 1 });

      expect(hasMore).toBe(false);
    });

    it("counts the owner's deployments in the requested state through the chain index", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentRepository } = setup({ wallet, listedDseqs: ["100"], deploymentCount: 42 });

      const { total } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 1 });

      expect(total).toBe(42);
      expect(deploymentRepository.countByOwnerAndState).toHaveBeenCalledWith(wallet.address, "active");
    });

    it("never counts fewer deployments than the page it is answering with", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "200"], deploymentCount: 0 });

      const { total } = await service.list({ query: { userId: wallet.userId }, skip: 10, limit: 10 });

      expect(total).toBe(12);
    });

    it("does not let a page past the end inflate the count", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: [], deploymentCount: 3 });

      const { total } = await service.list({ query: { userId: wallet.userId }, skip: 1000000, limit: 10 });

      expect(total).toBe(3);
    });

    it("answers with the page the chain gave when the console's index cannot be counted", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentRepository, logger } = setup({ wallet, listedDseqs: ["100", "200"] });
      deploymentRepository.countByOwnerAndState.mockRejectedValue(new Error("chain index unavailable"));

      const { deployments, hasMore } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments).toHaveLength(2);
      expect(hasMore).toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_COUNT_FAILED" }));
    });

    it("reports the count as unknown rather than guessing when the console's index cannot be counted", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentRepository } = setup({ wallet, listedDseqs: ["100", "200"] });
      deploymentRepository.countByOwnerAndState.mockRejectedValue(new Error("chain index unavailable"));

      const { total } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(total).toBeNull();
    });

    it("returns what the console holds about each listed deployment", async () => {
      const wallet = createInitializedUserWallet();
      const runtimeEndsAt = new Date("2026-09-20T10:00:00.000Z");
      const { service } = setup({
        wallet,
        listedDseqs: ["100"],
        settings: { "100": { name: "web", closed: false, runtimeLimitHours: 5, runtimeEndsAt } }
      });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments[0].settings).toEqual({
        name: "web",
        closed: false,
        runtimeLimitHours: 5,
        runtimeEndsAt: "2026-09-20T10:00:00.000Z"
      });
    });

    it("returns no settings for a deployment the console holds no row for", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100"] });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments[0].settings).toBeNull();
    });

    it("returns no runtime end for a deployment whose limit was never anchored", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100"], settings: { "100": { runtimeLimitHours: 5, runtimeEndsAt: null } } });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments[0].settings).toMatchObject({ runtimeLimitHours: 5, runtimeEndsAt: null });
    });

    it("asks the chain for active deployments when the caller names no state", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, deploymentArchiveReaderService } = setup({ wallet, listedDseqs: ["100"] });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(expect.objectContaining({ owner: wallet.address, state: "active" }));
      expect(deploymentArchiveReaderService.list).not.toHaveBeenCalled();
    });

    it("serves the archive from the console's index, asking the chain nothing", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, leaseHttpService, deploymentRepository, deploymentArchiveReaderService } = setup({
        wallet,
        listedDseqs: ["100"]
      });

      await service.list({ query: { userId: wallet.userId }, state: "closed", skip: 25, limit: 10, reverse: true });

      expect(deploymentArchiveReaderService.list).toHaveBeenCalledWith({
        owners: [wallet.address],
        wallet,
        skip: 25,
        limit: 10,
        reverse: true,
        search: undefined
      });
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
      expect(leaseHttpService.list).not.toHaveBeenCalled();
      expect(deploymentRepository.countByOwnerAndState).not.toHaveBeenCalled();
    });

    it("also lists the archive of the addresses the wallet left", async () => {
      const wallet = createInitializedUserWallet();
      const addressLeft = createAkashAddress();
      const { service, deploymentArchiveReaderService, userWalletSeedMoveRepository } = setup({ wallet, addressesLeft: [addressLeft] });

      await service.list({ query: { userId: wallet.userId }, state: "closed", skip: 0, limit: 10 });

      expect(userWalletSeedMoveRepository.findAddressesLeftBy).toHaveBeenCalledWith(wallet);
      expect(deploymentArchiveReaderService.list).toHaveBeenCalledWith(expect.objectContaining({ owners: [wallet.address, addressLeft] }));
    });

    it("lists what is running from the address the wallet has alone", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, userWalletSeedMoveRepository } = setup({ wallet, listedDseqs: ["100"], addressesLeft: [createAkashAddress()] });

      await service.list({ query: { userId: wallet.userId }, state: "active", skip: 0, limit: 10 });

      expect(userWalletSeedMoveRepository.findAddressesLeftBy).not.toHaveBeenCalled();
      expect(deploymentHttpService.findAll).toHaveBeenCalledTimes(1);
      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(expect.objectContaining({ owner: wallet.address }));
    });

    it("hands a search of the archive to the console's index rather than sweeping the chain", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, deploymentArchiveReaderService } = setup({ wallet });

      await service.list({ query: { userId: wallet.userId }, state: "closed", skip: 0, limit: 10, search: "web" });

      expect(deploymentArchiveReaderService.list).toHaveBeenCalledWith(expect.objectContaining({ search: "web", reverse: false }));
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
    });

    it("lists the archive from the chain when the console's index is unreachable", async () => {
      const wallet = createInitializedUserWallet();
      const unreachable = new ConnectionError(new Error("connect ECONNREFUSED"));
      const { service, deploymentHttpService, deploymentRepository, logger } = setup({ wallet, listedDseqs: ["100"], archiveError: unreachable });
      deploymentRepository.countByOwnerAndState.mockRejectedValue(unreachable);

      const result = await service.list({ query: { userId: wallet.userId }, state: "closed", skip: 0, limit: 10 });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(expect.objectContaining({ owner: wallet.address, state: "closed" }));
      expect(result.deployments.map(({ deployment }) => deployment.id.dseq)).toEqual(["100"]);
      expect(result.total).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_ARCHIVE_INDEX_UNREACHABLE", owners: [wallet.address] }));
    });

    it("fails the archive on an index error other than it being unreachable", async () => {
      const wallet = createInitializedUserWallet();
      const broken = new Error("column does not exist");
      const { service, deploymentHttpService } = setup({ wallet, archiveError: broken });

      await expect(service.list({ query: { userId: wallet.userId }, state: "closed", skip: 0, limit: 10 })).rejects.toBe(broken);
      expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
    });

    it("answers with the archive page, its count and whether another page follows as the index gave them", async () => {
      const wallet = createInitializedUserWallet();
      const archived = { deployments: [], total: 62, hasMore: true };
      const { service } = setup({ wallet, archived });

      const result = await service.list({ query: { userId: wallet.userId }, state: "closed", skip: 0, limit: 10 });

      expect(result).toEqual(archived);
    });

    it("asks the chain for the newest deployments first when the caller reverses the order", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService } = setup({ wallet, listedDseqs: ["100"] });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, reverse: true });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(expect.objectContaining({ pagination: expect.objectContaining({ reverse: true }) }));
    });

    it("leaves the chain's own order alone when the caller does not reverse it", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService } = setup({ wallet, listedDseqs: ["100"] });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(expect.objectContaining({ pagination: expect.objectContaining({ reverse: false }) }));
    });

    it("forwards the state and the order to the database it falls back to", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({ wallet, listedDseqs: ["100"] });
      deploymentHttpService.findAll.mockRejectedValue(createNetworkError("ECONNRESET"));

      await service.list({ query: { userId: wallet.userId }, state: "active", skip: 0, limit: 10, reverse: true });

      expect(fallbackDeploymentReaderService.findAll).toHaveBeenCalledWith(expect.objectContaining({ state: "active", reverse: true }));
    });

    it("returns the resource groups the chain described for each deployment", async () => {
      const wallet = createInitializedUserWallet();
      const groups = [createDeploymentInfoGroupSeed({ owner: wallet.address, dseq: "100" })];
      const { service } = setup({ wallet, listedDseqs: ["100"], listedGroups: groups });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(deployments[0].groups).toEqual(groups);
    });

    it("fetches leases while the settings query is still running", async () => {
      const wallet = createInitializedUserWallet();
      const { service, scopedDeploymentSettingRepository, leaseHttpService } = setup({ wallet, listedDseqs: ["100"] });
      let leasesStartedFirst = false;
      scopedDeploymentSettingRepository.findListedSettings.mockImplementation(async () => {
        await new Promise(resolve => setImmediate(resolve));
        leasesStartedFirst = leaseHttpService.list.mock.calls.length > 0;
        return new Map();
      });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10 });

      expect(leasesStartedFirst).toBe(true);
    });

    it("matches a deployment by the name the console holds for it", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "200"], settings: { "100": { name: "web" }, "200": { name: "database" } } });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["100"]);
    });

    it("matches a name whatever case the caller types it in", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100"], settings: { "100": { name: "My Web App" } } });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "wEB" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["100"]);
    });

    it("matches a deployment by its dseq", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "200"] });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "20" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["200"]);
    });

    it("spans every page the chain holds rather than the one the caller asked for", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService } = setup({
        wallet,
        searchPages: [
          { dseqs: ["100"], nextKey: "second" },
          { dseqs: ["200"], nextKey: null }
        ],
        settings: { "200": { name: "web" } }
      });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["200"]);
      expect(deploymentHttpService.findAll).toHaveBeenCalledTimes(2);
    });

    it("reports how many deployments matched, and pages through them", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({
        wallet,
        listedDseqs: ["100", "200", "300"],
        settings: { "100": { name: "web" }, "200": { name: "web-2" }, "300": { name: "web-3" } }
      });

      const { deployments, total, hasMore } = await service.list({ query: { userId: wallet.userId }, skip: 1, limit: 1, search: "web" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["200"]);
      expect(total).toBe(3);
      expect(hasMore).toBe(true);
    });

    it("reports no further page once the matches run out", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "200"], settings: { "100": { name: "web" }, "200": { name: "web-2" } } });

      const { hasMore } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(hasMore).toBe(false);
    });

    it("fetches leases for the matches on the page alone", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService } = setup({
        wallet,
        listedDseqs: ["100", "200", "300"],
        settings: { "100": { name: "web" }, "200": { name: "web-2" }, "300": { name: "web-3" } }
      });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 1, search: "web" });

      expect(leaseHttpService.list).toHaveBeenCalledTimes(1);
      expect(leaseHttpService.list).toHaveBeenCalledWith({ owner: wallet.address, dseq: "100" });
    });

    it("orders the matches newest first when the caller reverses the order", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({ wallet, listedDseqs: ["100", "2000", "300"] });

      const { deployments } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "0", reverse: true });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["2000", "300", "100"]);
    });

    it("reads the settings of every deployment it swept, in one query", async () => {
      const wallet = createInitializedUserWallet();
      const { service, scopedDeploymentSettingRepository } = setup({
        wallet,
        searchPages: [
          { dseqs: ["100"], nextKey: "second" },
          { dseqs: ["200"], nextKey: null }
        ]
      });

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(scopedDeploymentSettingRepository.findListedSettings).toHaveBeenCalledTimes(1);
      expect(scopedDeploymentSettingRepository.findListedSettings).toHaveBeenCalledWith({ wallet, dseqs: ["100", "200"] });
    });

    it("refuses a search over more deployments than it will span", async () => {
      const wallet = createInitializedUserWallet();
      const overTheBound = Array.from({ length: MAX_SEARCHABLE_DEPLOYMENTS + 1 }, (_, index) => String(index + 1));
      const { service, logger } = setup({ wallet, searchPages: [{ dseqs: overTheBound, nextKey: null }] });

      await expect(service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" })).rejects.toMatchObject({ status: 422 });
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "DEPLOYMENT_SEARCH_TOO_LARGE" }));
    });

    it("refuses without pulling the page beyond the cap", async () => {
      const wallet = createInitializedUserWallet();
      const atTheBound = Array.from({ length: MAX_SEARCHABLE_DEPLOYMENTS }, (_, index) => String(index + 1));
      const { service, deploymentHttpService } = setup({ wallet, searchPages: [{ dseqs: atTheBound, nextKey: "second" }] });

      await expect(service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" })).rejects.toMatchObject({ status: 422 });
      expect(deploymentHttpService.findAll).toHaveBeenCalledTimes(1);
    });

    it("sweeps the whole state again on the database rather than handing it a chain cursor", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({ wallet });
      deploymentHttpService.findAll
        .mockResolvedValueOnce(createSearchPage(wallet.address, ["100"], "rBcN+w=="))
        .mockRejectedValueOnce(createNetworkError("ECONNRESET"));
      const recorded = ["100", "200"];
      fallbackDeploymentReaderService.findAll.mockImplementation(async ({ key }) => {
        const offset = key ? parseInt(key, 10) || 0 : 0;
        return createSearchPage(wallet.address, [recorded[offset]], offset + 1 < recorded.length ? String(offset + 1) : null);
      });

      const { deployments, total } = await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "0" });

      expect(deployments.map(item => item.deployment.id.dseq)).toEqual(["100", "200"]);
      expect(total).toBe(2);
      expect(fallbackDeploymentReaderService.findAll).toHaveBeenNthCalledWith(1, expect.objectContaining({ key: undefined }));
    });

    it("has the database count the state, which is where its next page comes from", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({ wallet, listedDseqs: ["100"] });
      deploymentHttpService.findAll.mockRejectedValue(createNetworkError("ECONNRESET"));

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(fallbackDeploymentReaderService.findAll).toHaveBeenCalledWith(expect.objectContaining({ countTotal: true }));
    });

    it("falls back to the database for a search the chain cannot answer", async () => {
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({ wallet, listedDseqs: ["100"] });
      deploymentHttpService.findAll.mockRejectedValue(createNetworkError("ECONNRESET"));

      await service.list({ query: { userId: wallet.userId }, skip: 0, limit: 10, search: "web" });

      expect(fallbackDeploymentReaderService.findAll).toHaveBeenCalled();
    });

    it("forwards pagination as flat skip/limit when falling back to database", async () => {
      const deploymentList = createDeploymentListResponseSeed({}, 2);
      const wallet = createInitializedUserWallet();
      const { service, deploymentHttpService, fallbackDeploymentReaderService } = setup({
        wallet,
        fallbackDeploymentList: deploymentList
      });

      deploymentHttpService.findAll.mockRejectedValue(createNetworkError("ECONNRESET"));
      await service.list({ query: { userId: wallet.userId }, skip: 25, limit: 50 });

      expect(fallbackDeploymentReaderService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: wallet.address,
          state: "active",
          skip: 25,
          limit: 50
        })
      );
    });
  });

  describe("findNames", () => {
    it("reads the names under the user's own id when no wallet is found", async () => {
      const { service, scopedDeploymentSettingRepository, walletReaderService } = setup({ names: { "100": "web" } });
      vi.mocked(walletReaderService.findReadableWalletByUserId).mockResolvedValue(undefined);

      const names = await service.findNames("user-9", ["100"]);

      expect(scopedDeploymentSettingRepository.findNamesByDseqs).toHaveBeenCalledWith({ wallet: { userId: "user-9", organizationId: null }, dseqs: ["100"] });
      expect(names).toEqual({ "100": "web" });
    });

    it("answers every dseq asked about, with null for one the console never recorded", async () => {
      const { service, wallet } = setup({ names: { "100": "web" } });

      const names = await service.findNames(wallet.userId, ["100", "200"]);

      expect(names).toEqual({ "100": "web", "200": null });
    });

    it("answers null for a deployment the console recorded unnamed", async () => {
      const { service, wallet } = setup({ names: { "100": null } });

      const names = await service.findNames(wallet.userId, ["100"]);

      expect(names).toEqual({ "100": null });
    });

    it("looks the names up once, under the caller's own ability and user id", async () => {
      const { service, wallet, deploymentSettingRepository, scopedDeploymentSettingRepository, authService } = setup({ names: { "100": "web" } });

      await service.findNames(wallet.userId, ["100", "200"]);

      expect(deploymentSettingRepository.accessibleBy).toHaveBeenCalledWith(authService.ability, "read");
      expect(scopedDeploymentSettingRepository.findNamesByDseqs).toHaveBeenCalledExactlyOnceWith({ wallet, dseqs: ["100", "200"] });
    });

    it("reads nothing when asked about no deployment", async () => {
      const { service, wallet, scopedDeploymentSettingRepository } = setup();

      const names = await service.findNames(wallet.userId, []);

      expect(names).toEqual({});
      expect(scopedDeploymentSettingRepository.findNamesByDseqs).not.toHaveBeenCalled();
    });
  });

  describe("listWithResources", () => {
    it("passes status as state with offset pagination when skip is provided", async () => {
      const address = "akash1abc";
      const { service, deploymentHttpService } = setup();

      await service.listWithResources({ address, skip: 10, limit: 100, status: "active" });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: address,
          state: "active",
          pagination: expect.objectContaining({ offset: 10 })
        })
      );
    });

    it("passes status as state with offset pagination when status is closed", async () => {
      const address = "akash1abc";
      const { service, deploymentHttpService } = setup();

      await service.listWithResources({ address, skip: 0, limit: 50, status: "closed" });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: address,
          state: "closed",
          pagination: expect.objectContaining({ offset: 0 })
        })
      );
    });

    it("passes status as state without offset when skip is not provided", async () => {
      const address = "akash1abc";
      const { service, deploymentHttpService } = setup();

      await service.listWithResources({ address, status: "active" });

      expect(deploymentHttpService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          owner: address,
          state: "active"
        })
      );
    });

    it("reports the leases of every page the chain hands back, not only the first", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({
        wallet,
        listedDseqs: ["100", "200"],
        leasePages: [
          { leases: [createLeaseApiResponse({ owner: wallet.address, dseq: "100", gseq: 1, oseq: 1 })], nextKey: "second-page" },
          { leases: [createLeaseApiResponse({ owner: wallet.address, dseq: "200", gseq: 1, oseq: 1 })], nextKey: null }
        ]
      });

      const result = await service.listWithResources({ address: wallet.address, status: "active" });

      expect(result.results.map(({ dseq, leases }) => ({ dseq, leases: leases.map(({ id }) => id) }))).toEqual([
        { dseq: "100", leases: ["10011"] },
        { dseq: "200", leases: ["20011"] }
      ]);
    });

    it("answers a page that lists no deployment without reading the owner's leases", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService } = setup({ wallet, listedDseqs: [] });

      const result = await service.listWithResources({ address: wallet.address, status: "active" });

      expect(result).toEqual({ count: 0, results: [] });
      expect(leaseHttpService.list).not.toHaveBeenCalled();
    });

    it("attaches to each lease the provider looked up by the addresses of the listed deployments' leases only", async () => {
      const wallet = createInitializedUserWallet();
      const listedProvider = mock<ProviderList>({ owner: createAkashAddress(), hostUri: "https://listed.example.com:8443" });
      const unlistedProviderAddress = createAkashAddress();
      const { service, providerService } = setup({
        wallet,
        listedDseqs: ["100"],
        providers: [listedProvider],
        leasePages: [
          {
            leases: [
              createLeaseApiResponse({ owner: wallet.address, dseq: "100", gseq: 1, oseq: 1, provider: listedProvider.owner }),
              createLeaseApiResponse({ owner: wallet.address, dseq: "100", gseq: 2, oseq: 1, provider: listedProvider.owner }),
              createLeaseApiResponse({ owner: wallet.address, dseq: "999", gseq: 1, oseq: 1, provider: unlistedProviderAddress })
            ],
            nextKey: null
          }
        ]
      });

      const result = await service.listWithResources({ address: wallet.address, status: "active" });

      expect(providerService.getProviderListByAddresses).toHaveBeenCalledExactlyOnceWith([listedProvider.owner]);
      expect(result.results[0].leases.map(({ provider }) => ({ address: provider?.address, hostUri: provider?.hostUri }))).toEqual([
        { address: listedProvider.owner, hostUri: listedProvider.hostUri },
        { address: listedProvider.owner, hostUri: listedProvider.hostUri }
      ]);
    });

    it("leaves the provider out of a lease whose provider the lookup does not know", async () => {
      const wallet = createInitializedUserWallet();
      const { service } = setup({
        wallet,
        listedDseqs: ["100"],
        providers: [],
        leasePages: [{ leases: [createLeaseApiResponse({ owner: wallet.address, dseq: "100", gseq: 1, oseq: 1 })], nextKey: null }]
      });

      const result = await service.listWithResources({ address: wallet.address, status: "active" });

      expect(result.results[0].leases[0].provider).toBeUndefined();
    });

    it("skips the provider lookup when no listed deployment holds an active lease", async () => {
      const wallet = createInitializedUserWallet();
      const { service, providerService } = setup({
        wallet,
        listedDseqs: ["100"],
        leasePages: [{ leases: [createLeaseApiResponse({ owner: wallet.address, dseq: "999", gseq: 1, oseq: 1 })], nextKey: null }]
      });

      const result = await service.listWithResources({ address: wallet.address, status: "active" });

      expect(result.results[0].leases).toEqual([]);
      expect(providerService.getProviderListByAddresses).not.toHaveBeenCalled();
    });

    it("asks the chain for the next page of leases with the cursor it handed back", async () => {
      const wallet = createInitializedUserWallet();
      const { service, leaseHttpService } = setup({
        wallet,
        listedDseqs: ["100"],
        leasePages: [
          { leases: [], nextKey: "second-page" },
          { leases: [], nextKey: null }
        ]
      });

      await service.listWithResources({ address: wallet.address, status: "active" });

      expect(leaseHttpService.list.mock.calls).toEqual([
        [{ owner: wallet.address, state: "active", pagination: { limit: 1000 } }],
        [{ owner: wallet.address, state: "active", pagination: { key: "second-page", limit: 1000 } }]
      ]);
    });
  });

  function readLeasePages(pages: { leases: ReturnType<typeof createLeaseApiResponse>[]; nextKey: string | null }[]) {
    return vi.fn().mockImplementation(async ({ pagination }: { pagination?: { key?: string } }) => {
      const requested = pagination?.key ? pages.findIndex(({ nextKey }) => nextKey === pagination.key) + 1 : 0;
      const { leases, nextKey } = pages[requested] ?? pages[pages.length - 1];
      return { leases, pagination: { next_key: nextKey, total: String(leases.length) } };
    });
  }

  function createSearchPage(owner: string, dseqs: string[], nextKey: string | null): DeploymentListResponse {
    return {
      deployments: dseqs.map(dseq => createDeploymentInfoSeed({ owner, dseq })),
      pagination: { next_key: nextKey, total: String(dseqs.length) }
    };
  }

  function createNetworkError(code: string): AxiosError {
    const error = new AxiosError(code);
    error.code = code;
    return error;
  }

  function createHttpError(status: number): AxiosError {
    return new AxiosError("HTTP Error", undefined, undefined, undefined, {
      status,
      data: {},
      statusText: "Error",
      headers: {},
      config: {} as any
    });
  }

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: DeploymentReaderService.name });
  });

  function setup(
    input: {
      wallet?: PersonalWallet;
      inProjectScope?: boolean;
      reachableDseqs?: string[];
      fallbackDeploymentInfo?: ReturnType<typeof createDeploymentInfoSeed>;
      fallbackDeploymentList?: ReturnType<typeof createDeploymentListResponseSeed>;
      fallbackLeases?: ReturnType<typeof createLeaseApiResponse>[];
      leases?: ReturnType<typeof createLeaseApiResponse>[];
      leasePages?: { leases: ReturnType<typeof createLeaseApiResponse>[]; nextKey: string | null }[];
      recorded?: (Pick<DeploymentSettingsOutput, "sdl" | "manifestVersion"> & { name?: string | null; templateId?: string | null }) | null;
      listedDseqs?: string[];
      names?: Record<string, string | null>;
      settings?: Record<string, Partial<ListedDeploymentSetting>>;
      listedGroups?: ReturnType<typeof createDeploymentInfoGroupSeed>[];
      searchPages?: { dseqs: string[]; nextKey: string | null }[];
      nextKey?: string | null;
      chainTotal?: string;
      deploymentCount?: number;
      leaseGpus?: Map<string, LeaseGpusByLease>;
      providers?: ProviderList[];
      archived?: Awaited<ReturnType<DeploymentArchiveReaderService["list"]>>;
      archiveError?: Error;
      addressesLeft?: string[];
    } = {}
  ) {
    const defaultWallet = createInitializedUserWallet();
    const wallet = input.wallet ?? defaultWallet;
    const defaultDeploymentInfo = createDeploymentInfoSeed();
    const defaultDeploymentList = input.listedDseqs
      ? {
          deployments: input.listedDseqs.map(dseq => createDeploymentInfoSeed({ owner: wallet.address, dseq, groups: input.listedGroups })),
          pagination: { next_key: input.nextKey ?? null, total: input.chainTotal ?? String(input.listedDseqs.length) }
        }
      : createDeploymentListResponseSeed({}, 0);

    const mocks = {
      providerService: mock<ProviderService>({
        getProviderListByAddresses: vi.fn().mockResolvedValue(input.providers ?? []),
        getLeaseStatus: vi.fn().mockResolvedValue(null),
        toProviderAuth: vi.fn().mockResolvedValue({ type: "jwt", token: "test" })
      }),
      deploymentHttpService: mock<DeploymentHttpService>({
        findByOwnerAndDseq: vi.fn().mockResolvedValue(defaultDeploymentInfo),
        findAll: input.searchPages
          ? vi.fn().mockImplementation(async ({ pagination }: { pagination?: { key?: string } }) => {
              const pages = input.searchPages!;
              const requested = pagination?.key ? pages.findIndex(({ nextKey }) => nextKey === pagination.key) + 1 : 0;
              const page = pages[requested] ?? pages[pages.length - 1];
              return createSearchPage(wallet.address, page.dseqs, page.nextKey);
            })
          : vi.fn().mockResolvedValue(defaultDeploymentList)
      }),
      fallbackDeploymentReaderService: mock<FallbackDeploymentReaderService>({
        findByOwnerAndDseq: vi.fn().mockResolvedValue(input.fallbackDeploymentInfo ?? defaultDeploymentInfo),
        findAll: vi.fn().mockResolvedValue(input.fallbackDeploymentList ?? defaultDeploymentList)
      }),
      leaseHttpService: mock<LeaseHttpService>({
        list: input.leasePages
          ? readLeasePages(input.leasePages)
          : input.listedDseqs
            ? vi.fn().mockImplementation(async ({ dseq }: { dseq?: string }) => ({
                leases: dseq ? [createLeaseApiResponse({ owner: wallet.address, dseq })] : [],
                pagination: { next_key: null, total: dseq ? "1" : "0" }
              }))
            : vi.fn().mockResolvedValue({ leases: input.leases ?? [], pagination: { next_key: null, total: String(input.leases?.length ?? 0) } })
      }),
      fallbackLeaseReaderService: mock<FallbackLeaseReaderService>({
        list: vi.fn().mockResolvedValue({
          leases: input.fallbackLeases ?? [],
          pagination: { next_key: null, total: "0" }
        })
      }),
      messageService: mock<MessageService>(),
      walletReaderService: mock<WalletReaderService>({
        getReadableWalletByUserId: vi.fn().mockResolvedValue(wallet),
        findReadableWalletByUserId: vi.fn().mockResolvedValue(wallet)
      }),
      logger: mock<ReturnType<CreateLogger>>()
    };

    const recorded = input.recorded === undefined ? { sdl: "version: '2.0'", manifestVersion: "BAUG", name: null } : input.recorded;
    const scopedDeploymentSettingRepository = mock<DeploymentSettingRepository>({
      findOneOfWallet: vi
        .fn()
        .mockResolvedValue(
          recorded ? mock<DeploymentSettingsOutput>({ ...recorded, name: recorded.name ?? null, templateId: recorded.templateId ?? null }) : undefined
        ),
      findNamesByDseqs: vi.fn().mockResolvedValue(new Map(Object.entries(input.names ?? {}))),
      findListedSettings: vi
        .fn()
        .mockResolvedValue(
          new Map(
            Object.entries(input.settings ?? {}).map(([dseq, setting]) => [
              dseq,
              { name: null, closed: false, runtimeLimitHours: null, runtimeEndsAt: null, ...setting }
            ])
          )
        )
    });
    const deploymentSettingRepository = mock<DeploymentSettingRepository>({
      accessibleBy: vi.fn().mockReturnValue(scopedDeploymentSettingRepository)
    });
    const deploymentRepository = mock<DeploymentRepository>({
      countByOwnerAndState: vi.fn().mockResolvedValue(input.deploymentCount ?? input.listedDseqs?.length ?? 0)
    });
    const authService = mock<AuthService>({ ability: mock<AuthService["ability"]>() });
    const leaseGpuService = mock<LeaseGpuService>();
    leaseGpuService.findForDeployments.mockResolvedValue(input.leaseGpus ?? new Map());
    const deploymentArchiveReaderService = mock<DeploymentArchiveReaderService>({
      list: input.archiveError
        ? vi.fn().mockRejectedValue(input.archiveError)
        : vi.fn().mockResolvedValue(input.archived ?? { deployments: [], total: 0, hasMore: false })
    });
    const userWalletSeedMoveRepository = mock<UserWalletSeedMoveRepository>({
      findAddressesLeftBy: vi.fn().mockResolvedValue(input.addressesLeft ?? [])
    });
    const createLogger = vi.fn<CreateLogger>(() => mocks.logger);
    const signerService = mock<ManagedSignerService>({
      isDeploymentInProjectScope: vi.fn().mockResolvedValue(input.inProjectScope ?? true),
      filterDeploymentsInProjectScope: vi.fn(async (_wallet, dseqs) => input.reachableDseqs ?? [...dseqs])
    });

    const service = new DeploymentReaderService(
      mocks.providerService,
      mocks.deploymentHttpService,
      mocks.fallbackDeploymentReaderService,
      mocks.leaseHttpService,
      mocks.fallbackLeaseReaderService,
      mocks.messageService,
      mocks.walletReaderService,
      deploymentSettingRepository,
      deploymentRepository,
      authService,
      leaseGpuService,
      deploymentArchiveReaderService,
      signerService,
      userWalletSeedMoveRepository,
      createLogger
    );

    return {
      service,
      signerService,
      createLogger,
      ...mocks,
      wallet,
      deploymentSettingRepository,
      scopedDeploymentSettingRepository,
      deploymentRepository,
      authService,
      leaseGpuService,
      deploymentArchiveReaderService,
      userWalletSeedMoveRepository
    };
  }
});
