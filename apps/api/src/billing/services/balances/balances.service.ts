import { AuthzHttpService, DeploymentHttpService, DeploymentInfo, type ExactDepositDeploymentGrant } from "@akashnetwork/http-sdk";
import { Trace } from "@akashnetwork/instrumentation";
import { secondsToMilliseconds } from "date-fns";
import createError from "http-errors";
import { singleton } from "tsyringe";

import type { GetBalancesResponseOutput } from "@src/billing/http-schemas/balance.schema";
import { roundUsdToCentPrecision } from "@src/billing/lib/currency/currency";
import { type BillingConfig, InjectBillingConfig } from "@src/billing/providers";
import { type UserWalletInput, type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { Memoize } from "@src/caching/helpers";
import { BlockHttpService } from "@src/chain/services/block-http/block-http.service";
import { StatsService } from "@src/dashboard/services/stats/stats.service";
import { averageBlockTime } from "@src/utils/constants";

/** Several blocks long, so only a chain or node that stopped moving exceeds it. */
export const MAX_RECENT_BLOCK_WAIT_MS = secondsToMilliseconds(60);

export const RECENT_BLOCK_POLL_INTERVAL_MS = 1_000;

@singleton()
export class BalancesService {
  constructor(
    @InjectBillingConfig() private readonly config: BillingConfig,
    private readonly userWalletRepository: UserWalletRepository,
    private txManagerService: TxManagerService,
    private readonly authzHttpService: AuthzHttpService,
    private readonly deploymentHttpService: DeploymentHttpService,
    private readonly statsService: StatsService,
    private readonly blockHttpService: BlockHttpService
  ) {}

  @Trace()
  async refreshUserWalletLimits(userWallet: UserWalletOutput, options?: { endTrial: boolean }): Promise<void> {
    const update = await this.getFreshLimitsUpdate(userWallet);

    if (options?.endTrial && userWallet.isTrialing) {
      update.isTrialing = false;
      update.trialEndedAt = new Date();
    }

    if (!Object.keys(update).length) {
      return;
    }

    await this.userWalletRepository.updateById(userWallet.id, update);
  }

  async getFreshLimitsUpdate(userWallet: UserWalletOutput): Promise<Partial<UserWalletInput>> {
    const limits = await this.getFreshLimits(userWallet);
    const update: Partial<UserWalletInput> = {};

    if (userWallet.feeAllowance !== limits.fee) {
      update.feeAllowance = limits.fee;
    }

    if (userWallet.deploymentAllowance !== limits.deployment) {
      update.deploymentAllowance = limits.deployment;
    }

    return update;
  }

  async getFreshLimits(userWallet: Pick<UserWalletOutput, "address">): Promise<{ fee: number; deployment: number }> {
    const [fee, deployment] = await Promise.all([this.retrieveAndCalcFeeLimit(userWallet), this.retrieveDeploymentLimit(userWallet)]);
    return { fee, deployment };
  }

  @Trace()
  async retrieveAndCalcFeeLimit(userWallet: Pick<UserWalletOutput, "address">): Promise<number> {
    const fundingWalletAddress = await this.txManagerService.getFundingWalletAddress();
    const feeAllowance = await this.authzHttpService.getFeeAllowanceForGranterAndGrantee(fundingWalletAddress, userWallet.address!);

    if (!feeAllowance) {
      return 0;
    }

    return feeAllowance.allowance.spend_limit.reduce((acc, { denom, amount }) => (denom === "uakt" ? acc + parseInt(amount) : acc), 0);
  }

  @Trace()
  async retrieveDeploymentLimit(userWallet: Pick<UserWalletOutput, "address">): Promise<number> {
    const fundingWalletAddress = await this.txManagerService.getFundingWalletAddress();

    return this.#deploymentLimitOf(await this.authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee(fundingWalletAddress, userWallet.address!));
  }

  /** The height is where a write based on this limit starts overwriting what lands after it; `settledAt` makes it wait for a block later than that. */
  @Trace()
  async retrieveDeploymentLimitAtLatestHeight(
    userWallet: Pick<UserWalletOutput, "address">,
    { settledAt }: { settledAt?: Date } = {}
  ): Promise<{ limit: number; height: number }> {
    const [fundingWalletAddress, height] = await Promise.all([this.txManagerService.getFundingWalletAddress(), this.#findHeightLaterThan(settledAt)]);
    const grant = await this.authzHttpService.getValidDepositDeploymentGrantsForGranterAndGrantee(fundingWalletAddress, userWallet.address!, { height });

    return { limit: this.#deploymentLimitOf(grant), height };
  }

  async #findHeightLaterThan(settledAt: Date | undefined): Promise<number> {
    const deadline = Date.now() + MAX_RECENT_BLOCK_WAIT_MS;

    for (;;) {
      const { height, time } = await this.blockHttpService.getLatestBlock();
      if (!settledAt || (time && time > settledAt)) return height;

      if (Date.now() >= deadline) throw createError(503, "The chain has not produced a recent enough block to read the allowance from");

      await new Promise(resolve => setTimeout(resolve, RECENT_BLOCK_POLL_INTERVAL_MS));
    }
  }

  #deploymentLimitOf(grant: ExactDepositDeploymentGrant | undefined): number {
    const limit = grant?.authorization.spend_limits.find(limit => limit.denom === this.config.DEPLOYMENT_GRANT_DENOM);

    return limit ? parseInt(limit.amount, 10) : 0;
  }

  /**
   * Calculate the total escrow balance for all active deployments of a user
   * @param address User wallet address
   * @returns Total escrow balance
   */
  async calculateDeploymentEscrowBalance(address: string): Promise<number> {
    const activeDeploymentsResponse = await this.deploymentHttpService.findAll({ owner: address, state: "active" });
    const activeDeployments = activeDeploymentsResponse.deployments;

    return activeDeployments.reduce((total: number, deployment: DeploymentInfo) => {
      const escrowAccount = deployment.escrow_account;
      if (!escrowAccount) return total;

      return total + parseFloat(escrowAccount.state.funds.reduce((sum, { amount }) => sum + parseFloat(amount), 0).toFixed(18));
    }, 0);
  }

  @Memoize({ ttlInSeconds: averageBlockTime, maxEntries: 500 })
  async getFullBalanceMemoized(address: string): Promise<GetBalancesResponseOutput> {
    return this.getFullBalance(address);
  }

  async getFullBalance(address: string): Promise<GetBalancesResponseOutput> {
    const [balanceData, deploymentEscrowBalance] = await Promise.all([this.getFreshLimits({ address }), this.calculateDeploymentEscrowBalance(address)]);

    return {
      data: {
        balance: balanceData.deployment,
        deployments: deploymentEscrowBalance,
        total: balanceData.deployment + deploymentEscrowBalance
      }
    };
  }

  async getDeploymentBalanceInFiat(address: string): Promise<number> {
    const deployment = await this.retrieveDeploymentLimit({ address });
    return await this.toFiatAmount(deployment);
  }

  async toFiatAmount(uTokenAmount: number) {
    return this.ensure2floatingDigits(await this.#convertToFiatAmount(uTokenAmount / 1_000_000));
  }

  async #convertToFiatAmount(amount: number): Promise<number> {
    if (this.config.DEPLOYMENT_GRANT_DENOM === "uact") {
      return amount;
    }

    const coin = this.config.DEPLOYMENT_GRANT_DENOM === "uakt" ? "akt" : null;
    if (!coin) {
      throw new Error(`Unsupported deployment grant denom: ${this.config.DEPLOYMENT_GRANT_DENOM}`);
    }
    return await this.statsService.convertToFiatAmount(amount, coin);
  }

  ensure2floatingDigits(amount: number) {
    return roundUsdToCentPrecision(amount);
  }
}
