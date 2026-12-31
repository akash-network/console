import { singleton } from "tsyringe";

import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DeploymentSettingRepository } from "@src/deployment/repositories/deployment-setting/deployment-setting.repository";
import { LeaseRepository } from "@src/deployment/repositories/lease/lease.repository";
import { DeploymentFailoverRepository, type LatestFailover } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import type { FailoverSubject, LostLease } from "@src/failover/services/failover-starter/failover-starter.service";

export type WatchedLease = { subject: FailoverSubject; lease: LostLease; isClosed: boolean };

type DeploymentKey = { owner: string; dseq: string };

/** Which deployments failover looks after right now, for the watch that moves them and the cleanup that must leave them alone. */
@singleton()
export class FailoverWatchlistService {
  constructor(
    private readonly deploymentSettingRepository: DeploymentSettingRepository,
    private readonly leaseRepository: LeaseRepository,
    private readonly failoverRepository: DeploymentFailoverRepository,
    private readonly featureFlagsService: FeatureFlagsService
  ) {}

  /** The latest lease of every watched placement, without those a move is under way for or has already settled. */
  async findLeases(): Promise<WatchedLease[]> {
    const watched = await this.#findWatched();
    const subjectByKey = new Map(watched.map(({ subject, ...deployment }) => [keyOf(deployment), subject]));
    const deployments = watched.map(({ owner, dseq }) => ({ owner, dseq }));
    const [leases, failovers] = await Promise.all([this.leaseRepository.findLatestLeasesOf(deployments), this.failoverRepository.findLatestOf(deployments)]);
    const latestByPlacement = new Map(failovers.map(failover => [placementKeyOf(failover), failover]));

    return leases.flatMap(({ isClosed, ...lease }) => {
      const latest = latestByPlacement.get(placementKeyOf(lease));
      const subject = subjectByKey.get(keyOf(lease));

      return subject && !(latest && isSettled(latest, lease, isClosed)) ? [{ subject, lease, isClosed }] : [];
    });
  }

  /** Those of the deployments that failover is moving or is about to; the leases are read first, so a move that starts in between is seen by one of the reads. */
  async findBetweenProviders(deployments: DeploymentKey[]): Promise<Set<string>> {
    const watched = await this.findLeases();
    const moving = await this.failoverRepository.findAllMoving();
    const candidates = new Set(deployments.map(keyOf));

    return new Set([...moving, ...watched.map(({ lease }) => lease)].map(keyOf).filter(key => candidates.has(key)));
  }

  /** A deployment whose filer is gone has no one whose definition could be sent, so it is not watched. */
  async #findWatched(): Promise<(DeploymentKey & { subject: FailoverSubject })[]> {
    const deployments = await this.deploymentSettingRepository.findWithFailoverAcrossOrganizations();

    return deployments.flatMap(({ owner, dseq, userId, ...filing }) =>
      userId && this.featureFlagsService.isEnabledForSubject(FeatureFlags.DEPLOYMENT_FAILOVER, userId) ? [{ owner, dseq, subject: { ...filing, userId } }] : []
    );
  }
}

/** The indexer still names the lost lease for a while after a move, so only a move called off for a passing reason is tried again for it. */
function isSettled({ reason, status, outcome, fromOseq }: LatestFailover, { oseq }: LostLease, isClosed: boolean): boolean {
  if (status === "moving") return true;
  if (fromOseq !== oseq || outcome === "turned_off" || outcome === "provider_back") return false;

  const wasLeftOnOfflineProvider = reason === "provider_offline" && (outcome === "stores_data" || outcome === "too_many_moves");

  return !(isClosed && wasLeftOnOfflineProvider);
}

export function keyOf({ owner, dseq }: DeploymentKey): string {
  return `${owner}/${dseq}`;
}

function placementKeyOf({ gseq, ...deployment }: DeploymentKey & { gseq: number }): string {
  return `${keyOf(deployment)}/${gseq}`;
}
