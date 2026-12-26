import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { UserWalletRepository } from "@src/billing/repositories";
import type { RpcMessageService } from "@src/billing/services";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import type { ChainErrorService } from "@src/billing/services/chain-error/chain-error.service";
import type { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import type { WalletReloadJobService } from "@src/billing/services/wallet-reload-job/wallet-reload-job.service";
import type { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import type { CreateLogger } from "@src/core";
import type { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { CachedBalance, type CachedBalanceService } from "@src/deployment/services/cached-balance/cached-balance.service";
import type { DeploymentCloseJobService } from "@src/deployment/services/deployment-close-job/deployment-close-job.service";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import type { DrainingDeploymentService } from "@src/deployment/services/draining-deployment/draining-deployment.service";
import type { ReconcileManagedTxJobService } from "@src/deployment/services/reconcile-managed-tx/reconcile-managed-tx-job.service";
import type { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";
import { InitialDeploymentFundingService } from "./initial-deployment-funding.service";
import type { InitialDeploymentFundingInstrumentationService } from "./initial-deployment-funding-instrumentation.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedReservation } from "@test/seeders/db/reservation.seeder";

describe(InitialDeploymentFundingService.name, () => {
  it("never funds a lease from a reservation's wallet, which its reservation funds", async () => {
    const { service, reservationWallet, managedSignerService, instrumentation } = await setup();

    await service.fundOnLeaseStarted({ walletId: reservationWallet.id, address: reservationWallet.address!, dseq: "123" });

    expect(managedSignerService.executeDerivedTx).not.toHaveBeenCalled();
    expect(instrumentation.recordSkipped).toHaveBeenCalledWith("wallet_not_found", expect.objectContaining({ walletId: reservationWallet.id, dseq: "123" }));
  });

  async function setup() {
    const userWalletRepository = container.resolve(UserWalletRepository);
    const { organization } = await seedOrganizationWithOwner();
    const reservation = await seedReservation({ organizationId: organization.id });
    const { wallet } = await userWalletRepository.getOrCreateForReservation({ reservationId: reservation.id, organizationId: organization.id });
    const reservationWallet = await userWalletRepository
      .withReservationWallets()
      .updateById(wallet.id, { address: createAkashAddress(), activatedAt: new Date() }, { returning: true });

    const blockHttpService = mock<BlockHttpService>({ getCurrentHeight: vi.fn().mockResolvedValue(1000) });
    const drainingDeploymentService = mock<DrainingDeploymentService>({
      findLeases: vi.fn().mockResolvedValue([{ dseq: 123, owner: reservationWallet.address, denom: "uakt", blockRate: 50, predictedClosedHeight: 1100 }]),
      calculateAmountToTargetRunway: vi.fn().mockReturnValue(500_000)
    });
    const cachedBalanceService = mock<CachedBalanceService>({
      getFresh: vi.fn().mockResolvedValue(new CachedBalance(1_000_000, { headroom: 0, minDeposit: 500_000 }))
    });
    const managedSignerService = mock<ManagedSignerService>();
    const instrumentation = mock<InitialDeploymentFundingInstrumentationService>();

    const service = new InitialDeploymentFundingService(
      blockHttpService,
      drainingDeploymentService,
      cachedBalanceService,
      mock<RpcMessageService>(),
      managedSignerService,
      userWalletRepository,
      mock<DeploymentSettingRepository>(),
      mockConfigService<BillingConfigService>({ DEPLOYMENT_GRANT_DENOM: "uakt" }),
      mockConfigService<DeploymentConfigService>({ AUTO_TOP_UP_INITIAL_RUNWAY_IN_H: 4, AUTO_TOP_UP_DEDUP_COOLDOWN_IN_MIN: 60 }),
      mock<WalletReloadJobService>(),
      mock<DeploymentCloseJobService>(),
      mock<ReconcileManagedTxJobService>(),
      mock<ChainErrorService>(),
      instrumentation,
      mock<AccountStatusGuard>(),
      vi.fn<CreateLogger>(() => mock<ReturnType<CreateLogger>>())
    );

    return { service, reservationWallet, managedSignerService, instrumentation };
  }
});
