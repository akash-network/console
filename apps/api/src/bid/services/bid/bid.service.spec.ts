import type { Provider } from "@akashnetwork/database/dbSchemas/akash";
import type { BidHttpService } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type { UserWalletRepository } from "@src/billing/repositories";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { BlockedGpuService } from "@src/deployment/services/blocked-gpu/blocked-gpu.service";
import type { ProviderRepository } from "@src/provider/repositories/provider/provider.repository";
import { BidService } from "./bid.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createBid } from "@test/seeders/bid.seeder";
import { createProviderSeed, createProviderWithAttributeSignatures } from "@test/seeders/provider.seeder";

describe(BidService.name, () => {
  describe("list", () => {
    it("returns all bids when no auditor filter is configured", async () => {
      const { service, bidHttpService, userWalletRepository, authService } = setup({
        allowedAuditors: []
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1 };
      const mockBids = [createBid(), createBid(), createBid()];

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue(mockBids);

      const result = await service.list("123456");

      expect(result).toHaveLength(3);
      expect(bidHttpService.list).toHaveBeenCalledWith(userWallet.address, "123456");
    });

    it("lists the bids on the reservation's wallet when the request deploys on a reservation", async () => {
      const { service, bidHttpService, userWalletRepository, authService } = setup({
        allowedAuditors: []
      });

      const reservationWallet = { address: faker.finance.ethereumAddress(), userId: null, reservationId: "reservation-1" };
      const findFirst = vi.fn();

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(reservationWallet),
        findFirst
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue([createBid()]);

      await service.list("123456");

      expect(bidHttpService.list).toHaveBeenCalledWith(reservationWallet.address, "123456");
      expect(findFirst).not.toHaveBeenCalled();
      expect(userWalletRepository.accessibleBy).toHaveBeenCalledWith(authService.ability, "sign");
      expect(userWalletRepository.accessibleBy).not.toHaveBeenCalledWith(expect.anything(), expect.not.stringMatching(/^sign$/));
    });

    it("filters out bids that offer a blocked GPU model for trialing wallets", async () => {
      const { service, bidHttpService, userWalletRepository, authService } = setup({
        allowedAuditors: [],
        blockedGpuModels: ["nvidia/h100"]
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1, isTrialing: true };
      const blockedBid = createBidWithGpu("nvidia", "h100");
      const allowedBid = createBidWithGpu("nvidia", "rtx-4090");

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue([blockedBid, allowedBid]);

      const result = await service.list("123456");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(allowedBid);
    });

    it("shows a trialing wallet every GPU bid, blocked models included, when GPUs are turned off for the trial", async () => {
      const { service, bidHttpService, userWalletRepository, authService } = setup({
        allowedAuditors: [],
        blockedGpuModels: ["nvidia/h100"],
        isEveryGpuBlocked: true
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1, isTrialing: true };
      const blockedModelBid = createBidWithGpu("nvidia", "h100");
      const gpuBid = createBidWithGpu("nvidia", "rtx-4090");
      const cpuBid = createBid();

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue([blockedModelBid, gpuBid, cpuBid]);

      const result = await service.list("123456");

      expect(result).toEqual([blockedModelBid, gpuBid, cpuBid]);
    });

    it("does not filter blocked GPU bids for non-trialing wallets", async () => {
      const { service, bidHttpService, userWalletRepository, authService } = setup({
        allowedAuditors: [],
        blockedGpuModels: ["nvidia/h100"]
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1, isTrialing: false };
      const blockedBid = createBidWithGpu("nvidia", "h100");

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue([blockedBid]);

      const result = await service.list("123456");

      expect(result).toEqual([blockedBid]);
    });

    it("filters bids to only include audited providers", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { service, bidHttpService, userWalletRepository, authService, providerRepository } = setup({
        allowedAuditors: [auditor]
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1 };
      const auditedProvider1 = createProviderWithAttributeSignatures(auditor);
      const auditedProvider2 = createProviderWithAttributeSignatures(auditor);
      const unauditedProvider = {
        ...createProviderSeed(),
        providerAttributeSignatures: [],
        providerAttributes: []
      } as unknown as Provider;

      const mockBids = [
        createBid({ provider: auditedProvider1.owner }),
        createBid({ provider: auditedProvider2.owner }),
        createBid({ provider: unauditedProvider.owner })
      ];

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue(mockBids);
      providerRepository.getProvidersByAddressesWithAttributes.mockResolvedValue([auditedProvider1, auditedProvider2, unauditedProvider]);

      const result = await service.list("123456");

      expect(result).toHaveLength(2);
      expect(result.map(r => r.bid.id.provider)).toEqual([auditedProvider1.owner, auditedProvider2.owner]);
      expect(providerRepository.getProvidersByAddressesWithAttributes).toHaveBeenCalledWith([
        auditedProvider1.owner,
        auditedProvider2.owner,
        unauditedProvider.owner
      ]);
    });

    it("returns empty array when no bids match auditor requirements", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { service, bidHttpService, userWalletRepository, authService, providerRepository } = setup({
        allowedAuditors: [auditor]
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1 };
      const unauditedProvider1 = {
        ...createProviderSeed(),
        providerAttributeSignatures: [],
        providerAttributes: []
      } as unknown as Provider;
      const unauditedProvider2 = {
        ...createProviderSeed(),
        providerAttributeSignatures: [],
        providerAttributes: []
      } as unknown as Provider;

      const mockBids = [createBid({ provider: unauditedProvider1.owner }), createBid({ provider: unauditedProvider2.owner })];

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue(mockBids);
      providerRepository.getProvidersByAddressesWithAttributes.mockResolvedValue([unauditedProvider1, unauditedProvider2]);

      const result = await service.list("123456");

      expect(result).toHaveLength(0);
    });

    it("throws error when user wallet not found", async () => {
      const { service, userWalletRepository, authService } = setup({});

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(null)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);

      await expect(service.list("123456")).rejects.toMatchObject({
        status: 404,
        message: "UserWallet Not Found"
      });
    });

    it("handles empty bids array", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { service, bidHttpService, userWalletRepository, authService, providerRepository } = setup({
        allowedAuditors: [auditor]
      });

      const userWallet = { address: faker.finance.ethereumAddress(), userId: 1 };

      authService.ability = {} as unknown as AuthService["ability"];
      userWalletRepository.accessibleBy.mockReturnValue({
        findReservationWalletInRequest: vi.fn().mockResolvedValue(undefined),
        findFirst: vi.fn().mockResolvedValue(userWallet)
      } as unknown as ReturnType<UserWalletRepository["accessibleBy"]>);
      bidHttpService.list.mockResolvedValue([]);

      const result = await service.list("123456");

      expect(result).toHaveLength(0);
      expect(providerRepository.getProvidersByAddressesWithAttributes).not.toHaveBeenCalled();
    });
  });

  describe("listLeasableForWallet", () => {
    it("lists the given wallet's bids for the deployment, keeping only audited providers", async () => {
      const auditor = "akash1365yvmc4s7awdyj3n2sav7xfx76adc6dnmlx63";
      const { service, bidHttpService, providerRepository } = setup({ allowedAuditors: [auditor] });
      const auditedProvider = createProviderWithAttributeSignatures(auditor);
      const unauditedProvider = createProviderWithAttributeSignatures("akash1someoneelse");
      const auditedBid = createBid({ provider: auditedProvider.owner });
      const unauditedBid = createBid({ provider: unauditedProvider.owner });
      bidHttpService.list.mockResolvedValue([auditedBid, unauditedBid]);
      providerRepository.getProvidersByAddressesWithAttributes.mockResolvedValue([auditedProvider, unauditedProvider]);

      const result = await service.listLeasableForWallet({ address: "akash1owner" }, "123456");

      expect(bidHttpService.list).toHaveBeenCalledWith("akash1owner", "123456");
      expect(result).toEqual([auditedBid]);
    });

    it("drops bids offering a blocked gpu model for a trialing wallet", async () => {
      const { service, bidHttpService } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const blockedBid = createBidWithGpu("nvidia", "h100");
      const allowedBid = createBidWithGpu("nvidia", "rtx-4090");
      bidHttpService.list.mockResolvedValue([blockedBid, allowedBid]);

      const result = await service.listLeasableForWallet({ address: "akash1owner", isTrialing: true }, "123456");

      expect(result).toEqual([allowedBid]);
    });

    it("keeps bids offering a blocked gpu model for a paying wallet", async () => {
      const { service, bidHttpService } = setup({ blockedGpuModels: ["nvidia/h100"] });
      const blockedBid = createBidWithGpu("nvidia", "h100");
      bidHttpService.list.mockResolvedValue([blockedBid]);

      const result = await service.listLeasableForWallet({ address: "akash1owner", isTrialing: false }, "123456");

      expect(result).toEqual([blockedBid]);
    });

    it("drops every bid offering a GPU for a trialing wallet when GPUs are turned off for the trial", async () => {
      const { service, bidHttpService } = setup({ isEveryGpuBlocked: true });
      const gpuBid = createBidWithGpu("nvidia", "rtx-4090");
      const cpuBid = createBid();
      bidHttpService.list.mockResolvedValue([gpuBid, cpuBid]);

      const result = await service.listLeasableForWallet({ address: "akash1owner", isTrialing: true }, "123456");

      expect(result).toEqual([cpuBid]);
    });

    it("keeps bids offering a GPU for a paying wallet when GPUs are turned off for the trial", async () => {
      const { service, bidHttpService } = setup({ isEveryGpuBlocked: true });
      const gpuBid = createBidWithGpu("nvidia", "rtx-4090");
      bidHttpService.list.mockResolvedValue([gpuBid]);

      const result = await service.listLeasableForWallet({ address: "akash1owner", isTrialing: false }, "123456");

      expect(result).toEqual([gpuBid]);
    });
  });

  function setup(config: { allowedAuditors?: string[]; blockedGpuModels?: string[]; isEveryGpuBlocked?: boolean }) {
    const bidHttpService = mock<BidHttpService>();
    const authService = mock<AuthService>();
    const userWalletRepository = mock<UserWalletRepository>();
    const billingConfig = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_LEASE_ALLOWED_AUDITORS: config.allowedAuditors || []
    });
    const blockedGpuConfig = mockConfigService<BillingConfigService>({
      MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: config.blockedGpuModels || []
    });
    const blockedGpuService = new BlockedGpuService(blockedGpuConfig, mock<FeatureFlagsService>({ isEnabled: () => config.isEveryGpuBlocked ?? false }));
    const providerRepository = mock<ProviderRepository>();

    const service = new BidService(bidHttpService, authService, userWalletRepository, billingConfig, providerRepository, blockedGpuService);

    return {
      service,
      bidHttpService,
      authService,
      userWalletRepository,
      billingConfig,
      providerRepository,
      blockedGpuService
    };
  }

  function createBidWithGpu(vendor: string, model: string) {
    const bid = createBid();
    bid.bid.resources_offer[0].resources.gpu = {
      units: { val: "1" },
      attributes: [{ key: `vendor/${vendor}/model/${model}`, value: "true" }]
    };
    return bid;
  }
});
