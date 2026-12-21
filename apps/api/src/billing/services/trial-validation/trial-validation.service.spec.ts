import { MsgCreateDeployment } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { MsgCreateLease } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { mock } from "@akashnetwork/dev-config/test/mock";
import type { BidHttpService, DeploymentHttpService, DeploymentInfo } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { describe, expect, it, vi } from "bun:test";

import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import type { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import type { UserRepository } from "@src/user/repositories";
import { FAIR_USE_POLICY_REQUIRED_ERROR_CODE, TrialValidationService } from "./trial-validation.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createBid } from "@test/seeders/bid.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(TrialValidationService.name, () => {
  describe("validateLeaseGpuModels", () => {
    it("skips validation when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service, bidHttpService } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await service.validateLeaseGpuModels([createLeaseMessage()], wallet);

      expect(bidHttpService.list).not.toHaveBeenCalled();
    });

    it("skips validation when blocked-set is empty", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, bidHttpService } = setupGpu({ blockedGpuModels: [] });

      await service.validateLeaseGpuModels([createLeaseMessage()], wallet);

      expect(bidHttpService.list).not.toHaveBeenCalled();
    });

    it("allows lease when bid GPU is not in the blocked-set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: ["nvidia/h100"],
        bid: createBidWithGpu("nvidia", "rtx-4090", { dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).resolves.toBeUndefined();
    });

    it("rejects lease with 402 when bid GPU is in the blocked-set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: ["nvidia/h100"],
        bid: createBidWithGpu("nvidia", "h100", { dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({
        status: 402,
        message: expect.stringContaining("Nvidia H100")
      });
    });

    it("passes when there are no MsgCreateLease messages", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, bidHttpService } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await service.validateLeaseGpuModels([createDeploymentMessage()], wallet);

      expect(bidHttpService.list).not.toHaveBeenCalled();
    });

    it("rejects with 403 when the referenced bid cannot be resolved", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining("Referenced lease bid not found")
      });
    });

    it("rejects lease with 402 for any GPU bid when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBidWithGpu("nvidia", "rtx-4090", { dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({ status: 402, message: "GPUs not available on free trial: Add funds to unlock GPU access" });
    });

    it("rejects a lease on a GPU group when GPUs are turned off for the trial, even when the bid's offer leaves the GPU out", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBid({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" }),
        gpuUnitsByGseq: { 1: 1 }
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({ status: 402, message: "GPUs not available on free trial: Add funds to unlock GPU access" });
    });

    it("allows a lease on a CPU group of a deployment whose other group requests a GPU when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBid({ dseq: "111", gseq: 2, oseq: 1, bseq: 1, provider: "akash1prov" }),
        gpuUnitsByGseq: { 1: 1, 2: 0 }
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 2, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).resolves.toBeUndefined();
    });

    it("rejects a lease on a group whose GPU sits on a later resource than one without a GPU", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, deploymentHttpService } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBid({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });
      deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(
        mock<DeploymentInfo>({
          groups: [
            mock<DeploymentInfo["groups"][number]>({
              id: { owner: "akash1owner", dseq: "111", gseq: 1 },
              group_spec: mock<DeploymentInfo["groups"][number]["group_spec"]>({
                resources: [
                  mock<DeploymentInfo["groups"][number]["group_spec"]["resources"][number]>({ resource: mock({ gpu: undefined }) }),
                  mock<DeploymentInfo["groups"][number]["group_spec"]["resources"][number]>({ resource: mock({ gpu: { units: undefined } }) }),
                  mock<DeploymentInfo["groups"][number]["group_spec"]["resources"][number]>({
                    resource: mock({ gpu: { units: { val: "2" }, attributes: [] } })
                  })
                ]
              })
            })
          ]
        })
      );

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({ status: 402 });
    });

    it("refuses a lease when the deployment can't be read while GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBid({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" }),
        isDeploymentMissing: true
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).rejects.toMatchObject({ status: 403, message: "Referenced lease deployment not found: dseq=111" });
    });

    it("leaves the deployment unread while GPUs stay on for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, deploymentHttpService } = setupGpu({
        blockedGpuModels: ["nvidia/h100"],
        bid: createBid({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });

      await service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet);

      expect(deploymentHttpService.findByOwnerAndDseq).not.toHaveBeenCalled();
    });

    it("allows a CPU-only lease when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({
        blockedGpuModels: [],
        isEveryGpuBlocked: true,
        bid: createBid({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })
      });

      await expect(
        service.validateLeaseGpuModels([createLeaseMessage({ dseq: "111", gseq: 1, oseq: 1, bseq: 1, provider: "akash1prov" })], wallet)
      ).resolves.toBeUndefined();
    });
  });

  describe("validateDeploymentGpuModels", () => {
    it("skips validation when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "h100")], wallet)).resolves.toBeUndefined();
    });

    it("skips validation when blocked-set is empty", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: [] });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "h100")], wallet)).resolves.toBeUndefined();
    });

    it("allows deployment when requested GPU is not in the blocked-set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "rtx-4090")], wallet)).resolves.toBeUndefined();
    });

    it("rejects deployment with 402 when requested GPU is in the blocked-set", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "h100")], wallet)).rejects.toMatchObject({
        status: 402,
        message: expect.stringContaining("Nvidia H100")
      });
    });

    it("passes when there are no MsgCreateDeployment messages", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuModels([createLeaseMessage()], wallet)).resolves.toBeUndefined();
    });

    it("lets a trial deployment request any GPU, a blocked model included, when GPUs are turned off for the trial so it can get bids", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"], isEveryGpuBlocked: true });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "h100")], wallet)).resolves.toBeUndefined();
    });

    it("allows a CPU-only deployment when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: [], isEveryGpuBlocked: true });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessage()], wallet)).resolves.toBeUndefined();
    });

    it("allows a GPU deployment for a paying wallet when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service } = setupGpu({ blockedGpuModels: [], isEveryGpuBlocked: true });

      await expect(service.validateDeploymentGpuModels([createDeploymentMessageWithGpu("nvidia", "h100")], wallet)).resolves.toBeUndefined();
    });
  });

  describe("validateDeploymentGpuInterconnect", () => {
    it("skips validation when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuInterconnect([createInterconnectDeploymentMessage("auto")], wallet)).resolves.toBeUndefined();
    });

    it("skips validation when the blocked-set is empty", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: [] });

      await expect(service.validateDeploymentGpuInterconnect([createInterconnectDeploymentMessage("auto")], wallet)).resolves.toBeUndefined();
    });

    it("allows a trial deployment that does not request an interconnect", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuInterconnect([createDeploymentMessageWithGpu("nvidia", "rtx-4090")], wallet)).resolves.toBeUndefined();
    });

    it("rejects a trial deployment with 402 when an implicit interconnect group is requested", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuInterconnect([createInterconnectDeploymentMessage("auto")], wallet)).rejects.toMatchObject({
        status: 402,
        message: expect.stringContaining("GPU interconnect not available on free trial")
      });
    });

    it("rejects a trial deployment with 402 when an explicit interconnect group is requested", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuInterconnect([createInterconnectDeploymentMessage("pair0")], wallet)).rejects.toMatchObject({
        status: 402,
        message: expect.stringContaining("GPU interconnect not available on free trial")
      });
    });

    it("lets a trial deployment request an interconnect group when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"], isEveryGpuBlocked: true });

      await expect(service.validateDeploymentGpuInterconnect([createInterconnectDeploymentMessage("auto")], wallet)).resolves.toBeUndefined();
    });

    it("passes when there are no MsgCreateDeployment messages", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupGpu({ blockedGpuModels: ["nvidia/h100"] });

      await expect(service.validateDeploymentGpuInterconnect([createLeaseMessage()], wallet)).resolves.toBeUndefined();
    });
  });

  function createDeploymentMessage(): EncodeObject {
    return {
      typeUrl: `/${MsgCreateDeployment.$type}`,
      value: MsgCreateDeployment.fromPartial({})
    };
  }

  function createDeploymentMessageWithGpu(vendor: string, model: string): EncodeObject {
    return createDeploymentMessageWithGpuAttributes([{ key: `vendor/${vendor}/model/${model}`, value: "true" }]);
  }

  function createInterconnectDeploymentMessage(group: string): EncodeObject {
    return createDeploymentMessageWithGpuAttributes([
      { key: "vendor/nvidia/model/rtx-4090", value: "true" },
      { key: "interconnect/group", value: group }
    ]);
  }

  function createDeploymentMessageWithGpuAttributes(attributes: { key: string; value: string }[]): EncodeObject {
    return {
      typeUrl: `/${MsgCreateDeployment.$type}`,
      value: MsgCreateDeployment.fromPartial({
        groups: [
          {
            name: "test",
            resources: [
              {
                resource: {
                  id: 1,
                  gpu: {
                    units: { val: BigInt(1) },
                    attributes
                  }
                },
                count: 1
              }
            ]
          }
        ]
      })
    };
  }

  function createDeploymentMessageWithResources(groups: { cpuMillis?: number; memoryBytes?: number; gpuUnits?: number; count?: number }[][]): EncodeObject {
    return {
      typeUrl: `/${MsgCreateDeployment.$type}`,
      value: MsgCreateDeployment.fromPartial({
        groups: groups.map((units, index) => ({
          name: `group-${index}`,
          resources: units.map(unit => ({
            resource: {
              id: 1,
              cpu: { units: { val: BigInt(unit.cpuMillis ?? 0) } },
              memory: { quantity: { val: BigInt(unit.memoryBytes ?? 0) } },
              gpu: { units: { val: BigInt(unit.gpuUnits ?? 0) }, attributes: [] }
            },
            count: unit.count ?? 1
          }))
        }))
      })
    };
  }

  function createLeaseMessage(bidId?: { dseq?: string; gseq?: number; oseq?: number; bseq?: number; provider?: string; owner?: string }): EncodeObject {
    return {
      typeUrl: `/${MsgCreateLease.$type}`,
      value: MsgCreateLease.fromPartial({
        bidId: {
          owner: bidId?.owner ?? "akash1owner",
          dseq: bidId?.dseq ?? "111",
          gseq: bidId?.gseq ?? 1,
          oseq: bidId?.oseq ?? 1,
          bseq: bidId?.bseq ?? 1,
          provider: bidId?.provider ?? "akash1prov"
        }
      })
    };
  }

  function createBidWithGpu(
    vendor: string,
    model: string,
    ids: { dseq: string; gseq: number; oseq: number; bseq: number; provider: string }
  ): ReturnType<typeof createBid> {
    const bid = createBid({ dseq: ids.dseq, gseq: ids.gseq, oseq: ids.oseq, bseq: ids.bseq, provider: ids.provider });
    bid.bid.resources_offer[0].resources.gpu = {
      units: { val: "1" },
      attributes: [{ key: `vendor/${vendor}/model/${model}`, value: "true" }]
    };
    return bid;
  }

  describe("validateFairUsePolicyAccepted", () => {
    it("skips validation when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service, userRepository } = setupFairUse();

      await service.validateFairUsePolicyAccepted([createDeploymentMessage()], wallet);

      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it("skips validation when there is no MsgCreateDeployment", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, userRepository } = setupFairUse();

      await service.validateFairUsePolicyAccepted([createLeaseMessage()], wallet);

      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it("passes when the trial user has accepted the policy", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, userRepository } = setupFairUse({ user: createUser({ fairUsePolicyAcceptedAt: new Date() }) });

      await expect(service.validateFairUsePolicyAccepted([createDeploymentMessage()], wallet)).resolves.toBeUndefined();

      expect(userRepository.findById).toHaveBeenCalledWith(wallet.userId);
    });

    it("rejects with 403 and the fair_use_policy_required code when the trial user has not accepted", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupFairUse({ user: createUser({ fairUsePolicyAcceptedAt: null }) });

      await expect(service.validateFairUsePolicyAccepted([createDeploymentMessage()], wallet)).rejects.toMatchObject({
        status: 403,
        errorCode: FAIR_USE_POLICY_REQUIRED_ERROR_CODE
      });
    });

    it("rejects with 403 when the user row cannot be found", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupFairUse({ user: undefined });

      await expect(service.validateFairUsePolicyAccepted([createDeploymentMessage()], wallet)).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("validateDeploymentResources", () => {
    it("skips validation when wallet is not trialing", async () => {
      const wallet = createUserWallet({ isTrialing: false });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000 }]])], wallet)).resolves.toBeUndefined();
    });

    it("skips validation when both caps are configured to zero", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 0, maxMemoryGi: 0 });

      await expect(service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000 }]])], wallet)).resolves.toBeUndefined();
    });

    it("allows a trial deployment within the caps", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 4000, memoryBytes: 16 * 1024 ** 3 }]])], wallet)
      ).resolves.toBeUndefined();
    });

    it("rejects a trial deployment with 403 when CPU exceeds the cap", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000 }]])], wallet)).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining("limited to 4 CPU")
      });
    });

    it("rejects a trial deployment with 403 when memory exceeds the cap", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 1000, memoryBytes: 24 * 1024 ** 3 }]])], wallet)
      ).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining("limited to 16Gi of memory")
      });
    });

    it("applies the same caps to a trial granted a larger deployment allowance", async () => {
      const wallet = createUserWallet({ isTrialing: true, deploymentAllowance: 5_000_000 });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000 }]])], wallet)).rejects.toMatchObject({
        status: 403,
        message: expect.stringContaining("limited to 4 CPU")
      });
    });

    it("multiplies resources by the replica count", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 3000, count: 2 }]])], wallet)
      ).rejects.toMatchObject({ status: 403, message: expect.stringContaining("limited to 4 CPU") });
    });

    it("sums resources across all groups", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 3000 }], [{ cpuMillis: 3000 }]])], wallet)
      ).rejects.toMatchObject({ status: 403, message: expect.stringContaining("limited to 4 CPU") });
    });

    it("leaves a GPU group out of the caps when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16, isEveryGpuBlocked: true });

      await expect(
        service.validateDeploymentResources(
          [createDeploymentMessageWithResources([[{ cpuMillis: 16_000, memoryBytes: 64 * 1024 ** 3, gpuUnits: 1 }], [{ cpuMillis: 2000 }]])],
          wallet
        )
      ).resolves.toBeUndefined();
    });

    it("still caps the CPU groups of a GPU deployment when GPUs are turned off for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16, isEveryGpuBlocked: true });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 1000, gpuUnits: 1 }], [{ cpuMillis: 16_000 }]])], wallet)
      ).rejects.toMatchObject({ status: 403, message: expect.stringContaining("Requested 16 CPU") });
    });

    it("caps a GPU group while GPUs stay on for the trial", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(
        service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000, gpuUnits: 1 }]])], wallet)
      ).rejects.toMatchObject({ status: 403, message: expect.stringContaining("limited to 4 CPU") });
    });

    it("logs a structured rejection event when a cap is exceeded", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service, logger } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(service.validateDeploymentResources([createDeploymentMessageWithResources([[{ cpuMillis: 16_000 }]])], wallet)).rejects.toMatchObject({
        status: 403
      });

      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "TRIAL_RESOURCE_LIMIT_REJECTED", kind: "cpu", cpuMillis: 16_000, owner: wallet.address, userId: wallet.userId })
      );
    });

    it("passes when there are no MsgCreateDeployment messages", async () => {
      const wallet = createUserWallet({ isTrialing: true });
      const { service } = setupResources({ maxCpu: 4, maxMemoryGi: 16 });

      await expect(service.validateDeploymentResources([createLeaseMessage()], wallet)).resolves.toBeUndefined();
    });
  });

  describe("getTopUpMinAmountUsd", () => {
    it("returns the standard $20 floor when the wallet is not trialing", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      expect(service.getTopUpMinAmountUsd({ isTrialing: false })).toBe(20);
    });

    it("returns the configured trial minimum when the wallet is trialing", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      expect(service.getTopUpMinAmountUsd({ isTrialing: true })).toBe(100);
    });

    it("honors a custom trial minimum from config", () => {
      const { service } = setupTopUp({ trialMin: 250 });
      expect(service.getTopUpMinAmountUsd({ isTrialing: true })).toBe(250);
    });
  });

  describe("validateTopUpAmount", () => {
    it("resolves when no wallet is provided", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      expect(() => service.validateTopUpAmount(undefined, 1)).not.toThrow();
    });

    it("resolves for a registration-created wallet that was never activated", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      const wallet = createUserWallet({ isTrialing: true, activatedAt: null });
      expect(() => service.validateTopUpAmount(wallet, 1)).not.toThrow();
    });

    it("resolves for non-trial users paying at or above the standard minimum", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      const wallet = createUserWallet({ isTrialing: false });
      expect(() => service.validateTopUpAmount(wallet, 20)).not.toThrow();
      expect(() => service.validateTopUpAmount(wallet, 1000)).not.toThrow();
    });

    it("throws 402 for non-trial users paying below the standard minimum", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      const wallet = createUserWallet({ isTrialing: false });
      expect(() => service.validateTopUpAmount(wallet, 5)).toThrow(expect.objectContaining({ status: 402, message: "Top-up must be at least $20." }));
    });

    it("resolves for trial users paying at or above the trial minimum", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      const wallet = createUserWallet({ isTrialing: true });
      expect(() => service.validateTopUpAmount(wallet, 100)).not.toThrow();
      expect(() => service.validateTopUpAmount(wallet, 250)).not.toThrow();
    });

    it("throws 402 for trial users paying below the trial minimum", () => {
      const { service } = setupTopUp({ trialMin: 100 });
      const wallet = createUserWallet({ isTrialing: true });
      expect(() => service.validateTopUpAmount(wallet, 50)).toThrow(
        expect.objectContaining({ status: 402, message: "First top-up must be at least $100 while on the free trial." })
      );
    });
  });

  describe("getTrialWindow", () => {
    it("returns an empty window when the wallet is no longer trialing", () => {
      const { service } = setupTrialWindow({ trialDurationDays: 30 });
      const wallet = createUserWallet({ isTrialing: false, activatedAt: new Date("2026-08-01T00:00:00.000Z") });

      expect(service.getTrialWindow(wallet)).toEqual({ trialEndsAt: null, trialDurationDays: null });
    });

    it("counts the trial from activation when the wallet is activated", () => {
      const { service } = setupTrialWindow({ trialDurationDays: 30 });
      const wallet = createUserWallet({
        isTrialing: true,
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
        activatedAt: new Date("2026-08-10T00:00:00.000Z")
      });

      expect(service.getTrialWindow(wallet)).toEqual({ trialEndsAt: new Date("2026-09-09T00:00:00.000Z"), trialDurationDays: 30 });
    });

    it("falls back to wallet creation when activation has not been stamped", () => {
      const { service } = setupTrialWindow({ trialDurationDays: 30 });
      const wallet = createUserWallet({ isTrialing: true, createdAt: new Date("2026-08-01T00:00:00.000Z"), activatedAt: null });

      expect(service.getTrialWindow(wallet)).toEqual({ trialEndsAt: new Date("2026-08-31T00:00:00.000Z"), trialDurationDays: 30 });
    });

    it("reports the configured duration alongside the expiry it produced", () => {
      const { service } = setupTrialWindow({ trialDurationDays: 45 });
      const wallet = createUserWallet({ isTrialing: true, createdAt: new Date("2026-08-01T00:00:00.000Z"), activatedAt: null });

      expect(service.getTrialWindow(wallet)).toEqual({ trialEndsAt: new Date("2026-09-15T00:00:00.000Z"), trialDurationDays: 45 });
    });
  });

  function setupTrialWindow(input: { trialDurationDays: number }) {
    const config = mockConfigService<BillingConfigService>({
      TRIAL_ALLOWANCE_EXPIRATION_DAYS: input.trialDurationDays
    });
    const service = new TrialValidationService(
      config,
      mock<ProviderRepository>(),
      mock<BidHttpService>(),
      mock<BlockedGpuService>(),
      mock<UserRepository>(),
      mock<DeploymentHttpService>(),
      createLoggerStub().createLogger
    );
    return { service };
  }

  function setupTopUp(input: { trialMin: number }) {
    const providerRepository = mock<ProviderRepository>();
    const bidHttpService = mock<BidHttpService>();
    const blockedGpuService = mock<BlockedGpuService>();
    const config = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_MIN_TOP_UP_AMOUNT: input.trialMin
    });
    const service = new TrialValidationService(
      config,
      providerRepository,
      bidHttpService,
      blockedGpuService,
      mock<UserRepository>(),
      mock<DeploymentHttpService>(),
      createLoggerStub().createLogger
    );
    return { service };
  }

  function setupGpu(input: {
    blockedGpuModels: string[];
    bid?: ReturnType<typeof createBid>;
    isEveryGpuBlocked?: boolean;
    gpuUnitsByGseq?: Record<number, number>;
    isDeploymentMissing?: boolean;
  }) {
    const config = mock<BillingConfigService>();
    const providerRepository = mock<ProviderRepository>();
    const bidHttpService = mock<BidHttpService>();
    bidHttpService.list.mockResolvedValue(input.bid ? [input.bid] : []);
    const deploymentHttpService = mock<DeploymentHttpService>();
    deploymentHttpService.findByOwnerAndDseq.mockResolvedValue(
      input.isDeploymentMissing ? { code: 5, message: "deployment not found", details: [] } : deploymentWithGpuUnits(input.gpuUnitsByGseq ?? { 1: 0 })
    );
    const blockedGpuConfig = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: input.blockedGpuModels
    });
    const blockedGpuService = new BlockedGpuService(blockedGpuConfig, mock<FeatureFlagsService>({ isEnabled: () => input.isEveryGpuBlocked ?? false }));
    const service = new TrialValidationService(
      config,
      providerRepository,
      bidHttpService,
      blockedGpuService,
      mock<UserRepository>(),
      deploymentHttpService,
      createLoggerStub().createLogger
    );
    return { service, config, providerRepository, bidHttpService, blockedGpuService, deploymentHttpService };
  }

  function deploymentWithGpuUnits(gpuUnitsByGseq: Record<number, number>): DeploymentInfo {
    return mock<DeploymentInfo>({
      groups: Object.entries(gpuUnitsByGseq).map(([gseq, units]) =>
        mock<DeploymentInfo["groups"][number]>({
          id: { owner: "akash1owner", dseq: "111", gseq: Number(gseq) },
          group_spec: mock<DeploymentInfo["groups"][number]["group_spec"]>({
            resources: [
              mock<DeploymentInfo["groups"][number]["group_spec"]["resources"][number]>({
                resource: mock({ gpu: { units: { val: String(units) }, attributes: [] } })
              })
            ]
          })
        })
      )
    });
  }

  function setupResources(input: { maxCpu: number; maxMemoryGi: number; isEveryGpuBlocked?: boolean }) {
    const config = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_MAX_CPU: input.maxCpu,
      MANAGED_WALLET_TRIAL_MAX_MEMORY_GI: input.maxMemoryGi
    });
    const { createLogger, logger } = createLoggerStub();
    const service = new TrialValidationService(
      config,
      mock<ProviderRepository>(),
      mock<BidHttpService>(),
      new BlockedGpuService(
        mockConfigService<BillingConfigService>({ MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: [] }),
        mock<FeatureFlagsService>({ isEnabled: () => input.isEveryGpuBlocked ?? false })
      ),
      mock<UserRepository>(),
      mock<DeploymentHttpService>(),
      createLogger
    );
    return { service, logger };
  }

  function setupFairUse(input: { user?: ReturnType<typeof createUser> } = {}) {
    const userRepository = mock<UserRepository>();
    userRepository.findById.mockResolvedValue(input.user);
    const service = new TrialValidationService(
      mock<BillingConfigService>(),
      mock<ProviderRepository>(),
      mock<BidHttpService>(),
      mock<BlockedGpuService>(),
      userRepository,
      mock<DeploymentHttpService>(),
      createLoggerStub().createLogger
    );
    return { service, userRepository };
  }

  function createLoggerStub() {
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    return { createLogger, logger };
  }
});
