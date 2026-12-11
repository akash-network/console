import type { AkashBlockChanges } from "@src/akash/akash-changes";
import { isProviderChange } from "@src/akash/akash-changes";
import type { DeploymentAggState, LeaseAggState } from "@src/akash/deployment-reducer";
import { stateKey } from "@src/akash/deployment-reducer";

/** What a set of active leases adds to the network aggregates: counts, resources and the per-block price by denom, in 18-decimal Dec atomics. */
export interface NetworkContribution {
  leaseCount: number;
  cpuUnits: number;
  gpuUnits: number;
  memoryBytes: number;
  ephemeralStorageBytes: number;
  persistentStorageBytes: number;
  rateByDenom: Map<string, bigint>;
}

/**
 * One block's contribution to the network aggregates, measured as the change in the touched
 * deployments' active leases across the reducer fold. A lease is active after a block while it is open
 * and its predicted close height is above that block, matching the legacy dashboard. `expiryAdjustments`
 * moves each touched lease's scheduled drop-out to its new predicted close height, so leases whose
 * escrow runs out with no event at that height still leave the aggregates on time.
 */
export interface NetworkBlockDelta {
  height: number;
  leasesCreated: number;
  activeLeaseDelta: number;
  cpuUnitsDelta: number;
  gpuUnitsDelta: number;
  memoryBytesDelta: number;
  ephemeralStorageBytesDelta: number;
  persistentStorageBytesDelta: number;
  rateDeltaByDenom: Map<string, bigint>;
  expiryAdjustments: Map<bigint, NetworkContribution>;
}

export interface DeploymentNetworkSnapshot {
  leaseCount: number;
  active: NetworkContribution;
  expiries: Map<bigint, NetworkContribution>;
}

export function emptyContribution(): NetworkContribution {
  return { leaseCount: 0, cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0, rateByDenom: new Map() };
}

/** Adds `sign` times `source` into `target`, dropping denoms whose rate nets to zero. */
export function addContribution(target: NetworkContribution, source: NetworkContribution, sign: 1 | -1 = 1): void {
  target.leaseCount += sign * source.leaseCount;
  target.cpuUnits += sign * source.cpuUnits;
  target.gpuUnits += sign * source.gpuUnits;
  target.memoryBytes += sign * source.memoryBytes;
  target.ephemeralStorageBytes += sign * source.ephemeralStorageBytes;
  target.persistentStorageBytes += sign * source.persistentStorageBytes;
  for (const [denom, rate] of source.rateByDenom) {
    const next = (target.rateByDenom.get(denom) ?? 0n) + BigInt(sign) * rate;
    if (next === 0n) {
      target.rateByDenom.delete(denom);
    } else {
      target.rateByDenom.set(denom, next);
    }
  }
}

export function isEmptyContribution(contribution: NetworkContribution): boolean {
  return (
    contribution.leaseCount === 0 &&
    contribution.cpuUnits === 0 &&
    contribution.gpuUnits === 0 &&
    contribution.memoryBytes === 0 &&
    contribution.ephemeralStorageBytes === 0 &&
    contribution.persistentStorageBytes === 0 &&
    contribution.rateByDenom.size === 0
  );
}

/**
 * Captures the pre-apply contribution of every deployment the block's changes reference, as it stood after
 * the previous block. A deployment the reducer has not loaded (it is created by this block) snapshots as
 * empty, so its whole post-apply state counts as delta.
 */
export function snapshotNetworkState(states: Map<string, DeploymentAggState>, block: AkashBlockChanges): Map<string, DeploymentNetworkSnapshot> {
  const snapshots = new Map<string, DeploymentNetworkSnapshot>();
  for (const change of block.changes) {
    if (isProviderChange(change)) {
      continue;
    }
    const key = stateKey(change.key);
    if (!snapshots.has(key)) {
      snapshots.set(key, summarizeDeployment(states.get(key), block.height - 1));
    }
  }
  return snapshots;
}

export function diffNetworkDelta(
  before: Map<string, DeploymentNetworkSnapshot>,
  states: Map<string, DeploymentAggState>,
  block: AkashBlockChanges
): NetworkBlockDelta {
  const active = emptyContribution();
  const expiryAdjustments = new Map<bigint, NetworkContribution>();
  let leasesCreated = 0;

  for (const [key, prior] of before) {
    const current = summarizeDeployment(states.get(key), block.height);
    leasesCreated += current.leaseCount - prior.leaseCount;
    addContribution(active, current.active);
    addContribution(active, prior.active, -1);
    mergeExpiries(expiryAdjustments, current.expiries, 1);
    mergeExpiries(expiryAdjustments, prior.expiries, -1);
  }

  return {
    height: block.height,
    leasesCreated,
    activeLeaseDelta: active.leaseCount,
    cpuUnitsDelta: active.cpuUnits,
    gpuUnitsDelta: active.gpuUnits,
    memoryBytesDelta: active.memoryBytes,
    ephemeralStorageBytesDelta: active.ephemeralStorageBytes,
    persistentStorageBytesDelta: active.persistentStorageBytes,
    rateDeltaByDenom: active.rateByDenom,
    expiryAdjustments
  };
}

export function isEmptyNetworkDelta(delta: NetworkBlockDelta): boolean {
  return (
    delta.leasesCreated === 0 &&
    delta.activeLeaseDelta === 0 &&
    delta.cpuUnitsDelta === 0 &&
    delta.gpuUnitsDelta === 0 &&
    delta.memoryBytesDelta === 0 &&
    delta.ephemeralStorageBytesDelta === 0 &&
    delta.persistentStorageBytesDelta === 0 &&
    delta.rateDeltaByDenom.size === 0 &&
    delta.expiryAdjustments.size === 0
  );
}

export function isLeaseActiveAfter(lease: LeaseAggState, height: number): boolean {
  return lease.closedHeight === null && lease.predictedClosedHeight > BigInt(height);
}

function summarizeDeployment(state: DeploymentAggState | undefined, height: number): DeploymentNetworkSnapshot {
  const snapshot: DeploymentNetworkSnapshot = { leaseCount: 0, active: emptyContribution(), expiries: new Map() };
  if (!state) {
    return snapshot;
  }

  snapshot.leaseCount = state.leases.length;
  for (const lease of state.leases.filter(candidate => isLeaseActiveAfter(candidate, height))) {
    const contribution = leaseContribution(lease);
    addContribution(snapshot.active, contribution);
    const expiry = snapshot.expiries.get(lease.predictedClosedHeight) ?? emptyContribution();
    addContribution(expiry, contribution);
    snapshot.expiries.set(lease.predictedClosedHeight, expiry);
  }
  return snapshot;
}

function leaseContribution(lease: LeaseAggState): NetworkContribution {
  return {
    leaseCount: 1,
    cpuUnits: lease.cpuUnits,
    gpuUnits: lease.gpuUnits,
    memoryBytes: lease.memoryBytes,
    ephemeralStorageBytes: lease.ephemeralStorageBytes,
    persistentStorageBytes: lease.persistentStorageBytes,
    rateByDenom: lease.price === 0n ? new Map() : new Map([[lease.denom, lease.price]])
  };
}

function mergeExpiries(target: Map<bigint, NetworkContribution>, source: Map<bigint, NetworkContribution>, sign: 1 | -1): void {
  for (const [height, contribution] of source) {
    const entry = target.get(height) ?? emptyContribution();
    addContribution(entry, contribution, sign);
    if (isEmptyContribution(entry)) {
      target.delete(height);
    } else {
      target.set(height, entry);
    }
  }
}
