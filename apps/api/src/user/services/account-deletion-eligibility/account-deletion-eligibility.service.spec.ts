import { mock } from "@akashnetwork/dev-config/test/mock";
import type { DeploymentHttpService } from "@akashnetwork/http-sdk";
import { AxiosError, AxiosHeaders } from "axios";
import { InternalServerError, ServiceUnavailable } from "http-errors";
import { describe, expect, it } from "bun:test";

import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import type { BalancesService } from "@src/billing/services/balances/balances.service";
import { AccountDeletionEligibilityService } from "./account-deletion-eligibility.service";

import { createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createOrganizationWallet, createUserWallet } from "@test/seeders/user-wallet.seeder";

describe(AccountDeletionEligibilityService.name, () => {
  it("names the dseqs of the active deployments the wallet owns", async () => {
    const wallet = createUserWallet({ isTrialing: true });
    const { service, deploymentHttpService } = setup({ wallet, activeDseqs: ["101", "202"] });

    const eligibility = await service.assess(wallet.userId);

    expect(eligibility.activeDeploymentDseqs).toEqual(["101", "202"]);
    expect(deploymentHttpService.findAll).toHaveBeenCalledWith({ owner: wallet.address, state: "active" });
  });

  it("reports the remaining credits of a paying user as forfeitable", async () => {
    const wallet = createUserWallet({ isTrialing: false });
    const { service, balancesService } = setup({ wallet, balanceUsd: 12.5 });

    const eligibility = await service.assess(wallet.userId);

    expect(eligibility).toEqual({ activeDeploymentDseqs: [], isTrialing: false, forfeitableBalanceUsd: 12.5 });
    expect(balancesService.getDeploymentBalanceInFiat).toHaveBeenCalledWith(wallet.address);
  });

  it("does not count trial credits as forfeitable", async () => {
    const wallet = createUserWallet({ isTrialing: true });
    const { service, balancesService } = setup({ wallet, balanceUsd: 100 });

    const eligibility = await service.assess(wallet.userId);

    expect(eligibility).toEqual({ activeDeploymentDseqs: [], isTrialing: true, forfeitableBalanceUsd: 0 });
    expect(balancesService.getDeploymentBalanceInFiat).not.toHaveBeenCalled();
  });

  it("treats a wallet that never got an address as having nothing to block on", async () => {
    const wallet = createUserWallet({ isTrialing: false, address: null });
    const { service, deploymentHttpService, balancesService } = setup({ wallet });

    const eligibility = await service.assess(wallet.userId);

    expect(eligibility).toEqual({ activeDeploymentDseqs: [], isTrialing: false, forfeitableBalanceUsd: 0 });
    expect(deploymentHttpService.findAll).not.toHaveBeenCalled();
    expect(balancesService.getDeploymentBalanceInFiat).not.toHaveBeenCalled();
  });

  it("treats a user without a wallet as a trial user with nothing to block on", async () => {
    const { service } = setup({ wallet: undefined });

    const eligibility = await service.assess("user-without-wallet");

    expect(eligibility).toEqual({ activeDeploymentDseqs: [], isTrialing: true, forfeitableBalanceUsd: 0 });
  });

  it("assesses the same wallet the account deletion erases, whichever organization the request is active in", async () => {
    const { service, userWalletRepository } = setup({ wallet: undefined });

    await service.assess("user-123");

    expect(userWalletRepository.unscoped).toHaveBeenCalledWith("account-deletion");
    expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith("user-123");
  });

  describe("assessWallet", () => {
    it("assesses the wallet it is given without looking up a user's", async () => {
      const wallet = createOrganizationWallet();
      const { service, userWalletRepository, deploymentHttpService } = setup({ wallet: undefined, activeDseqs: ["303"], balanceUsd: 40 });

      const eligibility = await service.assessWallet(wallet);

      expect(eligibility).toEqual({ activeDeploymentDseqs: ["303"], isTrialing: false, forfeitableBalanceUsd: 40 });
      expect(deploymentHttpService.findAll).toHaveBeenCalledWith({ owner: wallet.address, state: "active" });
      expect(userWalletRepository.findOneByUserId).not.toHaveBeenCalled();
    });

    it("answers 503 when the chain answers the deployment lookup with a server error", async () => {
      const deploymentLookupError = chainAnsweredWith(500);
      const { service } = setup({ wallet: undefined, deploymentLookupError });

      const assessment = service.assessWallet(createOrganizationWallet());

      await expect(assessment).rejects.toBeInstanceOf(ServiceUnavailable);
      await expect(assessment).rejects.toMatchObject({ message: "Service temporarily unavailable", originalError: deploymentLookupError });
    });

    it("answers 503 when the chain cannot be reached for the balance", async () => {
      const { service } = setup({ wallet: undefined, balanceLookupError: new AxiosError("connect ECONNREFUSED", "ECONNREFUSED") });

      await expect(service.assessWallet(createOrganizationWallet())).rejects.toBeInstanceOf(ServiceUnavailable);
    });

    it("lets an error the chain did not cause through unchanged", async () => {
      const deploymentLookupError = new InternalServerError("Unexpected deployment shape");
      const { service } = setup({ wallet: undefined, deploymentLookupError });

      await expect(service.assessWallet(createOrganizationWallet())).rejects.toBe(deploymentLookupError);
    });

    it("lets a chain refusal through unchanged", async () => {
      const deploymentLookupError = chainAnsweredWith(400);
      const { service } = setup({ wallet: undefined, deploymentLookupError });

      await expect(service.assessWallet(createOrganizationWallet())).rejects.toBe(deploymentLookupError);
    });
  });

  function chainAnsweredWith(status: number) {
    return new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_RESPONSE, undefined, undefined, {
      status,
      statusText: "",
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() }
    });
  }

  function setup(input: {
    wallet: UserWalletOutput | undefined;
    activeDseqs?: string[];
    balanceUsd?: number;
    deploymentLookupError?: unknown;
    balanceLookupError?: unknown;
  }) {
    const userWalletRepository = mock<UserWalletRepository>();
    userWalletRepository.findOneByUserId.mockResolvedValue(input.wallet);
    userWalletRepository.unscoped.mockReturnValue(userWalletRepository);

    const deploymentHttpService = mock<DeploymentHttpService>();
    const deployments = (input.activeDseqs ?? []).map(dseq => createDeploymentInfoSeed({ dseq, owner: input.wallet?.address ?? undefined, state: "active" }));
    if (input.deploymentLookupError) {
      deploymentHttpService.findAll.mockRejectedValue(input.deploymentLookupError);
    } else {
      deploymentHttpService.findAll.mockResolvedValue({ deployments, pagination: { next_key: null, total: String(deployments.length) } });
    }

    const balancesService = mock<BalancesService>();
    if (input.balanceLookupError) {
      balancesService.getDeploymentBalanceInFiat.mockRejectedValue(input.balanceLookupError);
    } else {
      balancesService.getDeploymentBalanceInFiat.mockResolvedValue(input.balanceUsd ?? 0);
    }

    const service = new AccountDeletionEligibilityService(userWalletRepository, deploymentHttpService, balancesService);

    return { service, userWalletRepository, deploymentHttpService, balancesService };
  }
});
