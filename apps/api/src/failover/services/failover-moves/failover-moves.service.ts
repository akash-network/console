import { LIVE_LEASE_STATES, type RpcLease } from "@akashnetwork/http-sdk";
import assert from "http-assert";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { DeploymentFailoverMovesResponse } from "@src/failover/http-schemas/deployment-failover.schema";
import { type DeploymentFailoverOutput, DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import {
  assertEligible,
  DeploymentFailoverService,
  failoverEligibilityOf,
  type OwnedDeployment
} from "@src/failover/services/deployment-failover/deployment-failover.service";
import { FailoverStarterService } from "@src/failover/services/failover-starter/failover-starter.service";
import { OfflineProviderLeasesService } from "@src/failover/services/offline-provider-leases/offline-provider-leases.service";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { AccountStatusGuard } from "@src/user/services/account-status-guard/account-status-guard.service";

type FailoverMoves = DeploymentFailoverMovesResponse["data"];
type Lease = RpcLease["lease"];

const LISTED_MOVES = 20;

export const FAILOVER_NOT_HELD_BY_DATA_ERROR_CODE = "failover_not_held_by_data";
export const FAILOVER_NO_OTHER_PROVIDER_ERROR_CODE = "failover_no_other_provider";

@singleton()
export class FailoverMovesService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly deploymentFailoverService: DeploymentFailoverService,
    private readonly failoverRepository: DeploymentFailoverRepository,
    private readonly failoverStarterService: FailoverStarterService,
    private readonly offlineProviderLeasesService: OfflineProviderLeasesService,
    private readonly providerService: ProviderService,
    private readonly accountStatusGuard: AccountStatusGuard,
    private readonly authService: AuthService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FailoverMovesService.name });
  }

  async list(dseq: string): Promise<FailoverMoves> {
    return await this.#describe(await this.deploymentFailoverService.findOwned(dseq, "read"));
  }

  /** Only moves placements left on a provider that still doesn't answer, so no data is given up that its owner can reach again. */
  async moveWithoutData(dseq: string): Promise<FailoverMoves> {
    const { currentUser } = this.authService;
    await this.accountStatusGuard.assertMaySpend(currentUser);
    const deployment = await this.deploymentFailoverService.findOwned(dseq, "update");
    const { wallet, setting } = deployment;
    assertEligible(wallet, setting);
    assert(wallet.organizationId, 404, "Deployment not found");

    const held = await this.#findHeldByData(deployment, await this.#findHistory(deployment));
    if (!held.length) {
      throw createError(409, "This deployment isn't waiting on an offline provider for its data", { errorCode: FAILOVER_NOT_HELD_BY_DATA_ERROR_CODE });
    }

    const canMove = await Promise.all(held.map(async ({ id }) => await this.offlineProviderLeasesService.hasOtherHost(setting.sdl!, id)));
    if (!canMove.every(Boolean)) {
      throw createError(409, "No other provider can run this deployment right now. Try again later.", { errorCode: FAILOVER_NO_OTHER_PROVIDER_ERROR_CODE });
    }

    const subject = { walletId: wallet.id, organizationId: wallet.organizationId, userId: setting.userId ?? currentUser.id };
    for (const { id, price } of held) {
      const { owner, gseq, oseq, provider } = id;
      await this.failoverStarterService.start(subject, { owner, dseq, gseq, oseq, provider, price }, "requested");
    }
    this.#logger.info({ event: "FAILOVER_WITHOUT_DATA_REQUESTED", dseq, userId: currentUser.id, placementCount: held.length });

    return await this.#describe(deployment);
  }

  async #findHistory({ wallet, setting }: OwnedDeployment): Promise<DeploymentFailoverOutput[]> {
    return await this.failoverRepository.findHistoryOf({ owner: wallet.address, dseq: setting.dseq }, LISTED_MOVES);
  }

  async #describe(deployment: OwnedDeployment): Promise<FailoverMoves> {
    const history = await this.#findHistory(deployment);
    const isEligible = failoverEligibilityOf(deployment.wallet, deployment.setting) === "eligible";

    const canMoveWithoutData = isEligible && (await this.#findHeldByData(deployment, history)).length > 0;

    return { canMoveWithoutData, moves: history.map(toMove) };
  }

  async #findHeldByData({ leases }: OwnedDeployment, history: DeploymentFailoverOutput[]): Promise<Lease[]> {
    const leftBehind = leases.filter(lease => isLeftBehindForData(lease, history));
    const isStillGone = await Promise.all(leftBehind.map(async ({ id }) => await this.providerService.isUnreachable(id.provider)));

    return leftBehind.filter((_, index) => isStillGone[index]);
  }
}

function isLeftBehindForData({ id, state }: Lease, history: DeploymentFailoverOutput[]): boolean {
  const latest = history.find(({ gseq }) => gseq === id.gseq);

  return (
    latest?.outcome === "stores_data" && latest.fromOseq === id.oseq && latest.fromProvider === id.provider && LIVE_LEASE_STATES.some(live => live === state)
  );
}

function toMove({ id, gseq, reason, status, outcome, fromProvider, toProvider, createdAt, finishedAt, dnsChanges }: DeploymentFailoverOutput) {
  return {
    id,
    gseq,
    reason,
    status,
    outcome,
    fromProvider,
    toProvider,
    startedAt: createdAt.toISOString(),
    finishedAt: finishedAt?.toISOString() ?? null,
    domains: (dnsChanges ?? []).map(({ domain, toHost, state }) => ({ domain, toHost, state }))
  };
}
