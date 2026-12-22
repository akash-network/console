import groupBy from "lodash/groupBy";
import { inject, singleton } from "tsyringe";

import type { LegacyProviderSnapshot, LegacySnapshotGpu, LegacySnapshotNode } from "@src/domain/legacy-provider-day/legacy-provider-day";
import { LEGACY_PG_CLIENT, type LegacyDatabase } from "@src/providers/legacy-postgres.provider";

type ResourceColumns = `${"active" | "pending" | "available"}${"Cpu" | "Gpu" | "Memory" | "EphemeralStorage" | "PersistentStorage"}`;

type SnapshotRow = Omit<LegacyProviderSnapshot, "active" | "pending" | "available" | "nodes"> & { id: string } & Record<ResourceColumns, bigint | null>;

type NodeRow = Omit<LegacySnapshotNode, "gpus"> & { id: string; snapshotId: string };

type NodeWithGpus = NodeRow & { gpus: LegacySnapshotGpu[] };

type GpuRow = LegacySnapshotGpu & { snapshotNodeId: string };

const DAY_IN_MS = 24 * 60 * 60 * 1000;

/** Reads the legacy indexer's provider snapshots, never writing to them. */
@singleton()
export class LegacyProviderSnapshotRepository {
  readonly #sql: LegacyDatabase;

  constructor(@inject(LEGACY_PG_CLIENT) sql: LegacyDatabase) {
    this.#sql = sql;
  }

  async findFirstDay(): Promise<string | null> {
    const [{ firstDay }] = await this.#sql<{ firstDay: string | null }[]>`
      SELECT to_char(min("checkDate") AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "firstDay"
      FROM "providerSnapshot"
      WHERE "isLastSuccessOfDay" = TRUE
    `;

    return firstDay;
  }

  /** One snapshot per provider, the last successful one of the UTC day, ordered by owner so `afterOwner` resumes where the previous page stopped. */
  async findLastSuccessfulSnapshots(input: { date: string; afterOwner?: string; limit: number }): Promise<LegacyProviderSnapshot[]> {
    const sql = this.#sql;
    const dayStart = new Date(`${input.date}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + DAY_IN_MS);

    const snapshots = await sql<SnapshotRow[]>`
      SELECT DISTINCT ON (ps."owner")
        ps."id",
        ps."owner",
        p."hostUri",
        ps."checkDate",
        ps."leaseCount",
        ps."deploymentCount",
        ps."activeCPU" AS "activeCpu",
        ps."activeGPU" AS "activeGpu",
        ps."activeMemory",
        ps."activeEphemeralStorage",
        ps."activePersistentStorage",
        ps."pendingCPU" AS "pendingCpu",
        ps."pendingGPU" AS "pendingGpu",
        ps."pendingMemory",
        ps."pendingEphemeralStorage",
        ps."pendingPersistentStorage",
        ps."availableCPU" AS "availableCpu",
        ps."availableGPU" AS "availableGpu",
        ps."availableMemory",
        ps."availableEphemeralStorage",
        ps."availablePersistentStorage"
      FROM "providerSnapshot" ps
      INNER JOIN "provider" p ON p."owner" = ps."owner"
      WHERE ps."isLastSuccessOfDay" = TRUE
        AND ps."checkDate" >= ${dayStart}
        AND ps."checkDate" < ${dayEnd}
        ${input.afterOwner === undefined ? sql`` : sql`AND ps."owner" > ${input.afterOwner}`}
      ORDER BY ps."owner", ps."checkDate" DESC
      LIMIT ${input.limit}
    `;

    const nodesBySnapshot = groupBy(await this.#findNodes(snapshots.map(snapshot => snapshot.id)), node => node.snapshotId);

    return snapshots.map(snapshot => toLegacyProviderSnapshot(snapshot, nodesBySnapshot[snapshot.id] ?? []));
  }

  async #findNodes(snapshotIds: string[]): Promise<NodeWithGpus[]> {
    if (snapshotIds.length === 0) return [];

    const nodes = await this.#sql<NodeRow[]>`
      SELECT
        n."id",
        n."snapshotId",
        n."gpuAllocatable",
        n."gpuAllocated"
      FROM "providerSnapshotNode" n
      WHERE n."snapshotId" = ANY(${snapshotIds}::uuid[])
      ORDER BY n."snapshotId", n."id"
    `;

    const gpusByNode = groupBy(await this.#findGpus(nodes.filter(node => (node.gpuAllocatable ?? 0n) > 0n).map(node => node.id)), gpu => gpu.snapshotNodeId);

    return nodes.map(node => ({ ...node, gpus: (gpusByNode[node.id] ?? []).map(gpu => ({ vendor: gpu.vendor, name: gpu.name })) }));
  }

  async #findGpus(snapshotNodeIds: string[]): Promise<GpuRow[]> {
    if (snapshotNodeIds.length === 0) return [];

    return await this.#sql<GpuRow[]>`
      SELECT g."snapshotNodeId", g."vendor", g."name"
      FROM "providerSnapshotNodeGPU" g
      WHERE g."snapshotNodeId" = ANY(${snapshotNodeIds}::uuid[])
      ORDER BY g."snapshotNodeId", g."id"
    `;
  }
}

function toLegacyProviderSnapshot(row: SnapshotRow, nodes: NodeWithGpus[]): LegacyProviderSnapshot {
  return {
    owner: row.owner,
    hostUri: row.hostUri,
    checkDate: row.checkDate,
    leaseCount: row.leaseCount,
    deploymentCount: row.deploymentCount,
    active: {
      cpu: row.activeCpu,
      gpu: row.activeGpu,
      memory: row.activeMemory,
      ephemeralStorage: row.activeEphemeralStorage,
      persistentStorage: row.activePersistentStorage
    },
    pending: {
      cpu: row.pendingCpu,
      gpu: row.pendingGpu,
      memory: row.pendingMemory,
      ephemeralStorage: row.pendingEphemeralStorage,
      persistentStorage: row.pendingPersistentStorage
    },
    available: {
      cpu: row.availableCpu,
      gpu: row.availableGpu,
      memory: row.availableMemory,
      ephemeralStorage: row.availableEphemeralStorage,
      persistentStorage: row.availablePersistentStorage
    },
    nodes: nodes.map(toLegacySnapshotNode)
  };
}

function toLegacySnapshotNode(node: NodeWithGpus): LegacySnapshotNode {
  return {
    gpuAllocatable: node.gpuAllocatable,
    gpuAllocated: node.gpuAllocated,
    gpus: node.gpus
  };
}
