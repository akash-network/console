import type { RpcLease } from "@akashnetwork/http-sdk";
import assert from "http-assert";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import type { UserWalletOutput, WalletInitialized } from "@src/billing/repositories";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { WalletReaderService } from "@src/billing/services/wallet-reader/wallet-reader.service";
import { CloudflareDnsService } from "@src/cloudflare/services/cloudflare-dns/cloudflare-dns.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { DeploymentSettingRepository, type DeploymentSettingsOutput } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import type { DeploymentFailoverResponse, FailoverEligibility } from "@src/failover/http-schemas/deployment-failover.schema";
import { customDomainsOf } from "@src/failover/lib/custom-domains/custom-domains";
import { hasCustomerStorage } from "@src/failover/lib/customer-storage/customer-storage";

type DeploymentFailover = DeploymentFailoverResponse["data"];

export type OwnedDeployment = { wallet: WalletInitialized; setting: DeploymentSettingsOutput; leases: RpcLease["lease"][] };

export const FAILOVER_UNAVAILABLE_ERROR_CODE = "failover_unavailable";

const INELIGIBLE_MESSAGES: Record<Exclude<FailoverEligibility, "eligible">, string> = {
  trial: "Failover is available once you add credits to your account",
  reservation: "This deployment runs on a reservation, which is tied to one provider",
  closed: "This deployment is closed",
  no_definition: "Console has no definition for this deployment, so it can't start it on another provider"
};

@singleton()
export class DeploymentFailoverService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly walletReaderService: WalletReaderService,
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly deploymentReaderService: DeploymentReaderService,
    private readonly signerService: ManagedSignerService,
    private readonly cloudflareDnsService: CloudflareDnsService,
    private readonly authService: AuthService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: DeploymentFailoverService.name });
  }

  async get(dseq: string): Promise<DeploymentFailover> {
    const { wallet, setting } = await this.findOwned(dseq, "read");

    return await this.#describe(wallet, setting);
  }

  /** Turning it off is always allowed and never waits on the chain, so no deployment stays opted in against its owner's wish. */
  async update(dseq: string, isEnabled: boolean): Promise<DeploymentFailover> {
    const { id: userId } = this.authService.currentUser;
    const wallet = await this.walletReaderService.getWalletByUserId(userId);
    const setting = await this.#findSetting(wallet, dseq, "update");
    if (isEnabled) {
      await this.#findOnChain(wallet, dseq);
      assertEligible(wallet, setting);
    }

    const updated = await this.deploymentSettingRepository
      .accessibleBy(this.authService.ability, "update")
      .updateBy({ id: setting.id }, { failoverEnabled: isEnabled }, { returning: true });
    assert(updated, 404, "Deployment not found");

    this.#logger.info({ event: "DEPLOYMENT_FAILOVER_CHANGED", dseq, userId, organizationId: setting.organizationId, isEnabled });

    return await this.#describe(wallet, { ...setting, failoverEnabled: updated.failoverEnabled });
  }

  async findOwned(dseq: string, action: "read" | "update"): Promise<OwnedDeployment> {
    const { id: userId } = this.authService.currentUser;
    const wallet =
      action === "read" ? await this.walletReaderService.getReadableWalletByUserId(userId) : await this.walletReaderService.getWalletByUserId(userId);
    const setting = await this.#findSetting(wallet, dseq, action);

    return { wallet, setting, leases: await this.#findOnChain(wallet, dseq) };
  }

  async #describe(wallet: WalletInitialized, setting: DeploymentSettingsOutput): Promise<DeploymentFailover> {
    const domains = setting.sdl ? customDomainsOf(setting.sdl).map(({ domain }) => domain) : [];
    const updatable = await this.cloudflareDnsService.findUpdatable(setting.organizationId!, domains);

    return {
      isEnabled: setting.failoverEnabled,
      eligibility: failoverEligibilityOf(wallet, setting),
      storesData: !!setting.sdl && hasCustomerStorage(setting.sdl),
      domains: domains.map(domain => ({ domain, isUpdatedByConsole: updatable.has(domain) }))
    };
  }

  /** Members may have filed one deployment in several projects, so a caller limited to some projects needs to reach every one of its rows. */
  async #findSetting(wallet: WalletInitialized, dseq: string, action: "read" | "update"): Promise<DeploymentSettingsOutput> {
    const setting = await this.deploymentSettingRepository.accessibleBy(this.authService.ability, action).findOneOfWallet(wallet, dseq);
    assert(setting && (await this.signerService.isDeploymentInProjectScope(wallet, dseq, action)), 404, "Deployment not found");

    return setting;
  }

  /** An organization files its reservations' deployments beside its own, so the chain is asked whether the wallet whose rules are applied owns this one. */
  async #findOnChain(wallet: WalletInitialized, dseq: string): Promise<RpcLease["lease"][]> {
    const found = await this.deploymentReaderService.findListedByOwnerAndDseq(wallet.address, dseq);
    assert(found, 404, "Deployment not found");

    return found.leases;
  }
}

export function assertEligible(wallet: UserWalletOutput, setting: DeploymentSettingsOutput): void {
  const eligibility = failoverEligibilityOf(wallet, setting);
  if (eligibility === "eligible") return;

  throw createError(eligibility === "trial" ? 402 : 409, INELIGIBLE_MESSAGES[eligibility], {
    errorCode: FAILOVER_UNAVAILABLE_ERROR_CODE,
    data: { eligibility }
  });
}

export function failoverEligibilityOf(
  wallet: Pick<UserWalletOutput, "isTrialing" | "reservationId">,
  setting: Pick<DeploymentSettingsOutput, "closed" | "sdl">
): FailoverEligibility {
  if (setting.closed) return "closed";
  if (wallet.reservationId) return "reservation";
  if (wallet.isTrialing) return "trial";

  return setting.sdl ? "eligible" : "no_definition";
}
