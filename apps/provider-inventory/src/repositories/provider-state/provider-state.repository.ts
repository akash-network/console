import { and, arrayOverlaps, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { providerIncidents } from "@src/model-schemas/provider-incident/provider-incident.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import type { ClusterState } from "@src/types/inventory";
import { DbDriver } from "../db-driver/db-driver";

export interface ProviderStateRow {
  owner: string;
  hostUri: string;
  isOnline: boolean;
  isOnlineSince: Date | null;
  lastSeenAt: Date | null;
  akashVersion: string | null;
  cosmosSdkVersion: string | null;
  ip: string | null;
  ipRegion: string | null;
  ipRegionCode: string | null;
  ipCountry: string | null;
  ipCountryCode: string | null;
  ipLat: string | null;
  ipLon: string | null;
  cluster: ClusterState;
}

export interface OnlineClusterRow {
  owner: string;
  hostUri: string;
  cluster: ClusterState;
}

const isStreaming = and(eq(providerInventory.isOnline, true), isNotNull(providerInventory.isOnlineSince));

/** An empty inventory means no stream message was ever stored, so an open incident on such a row says when dialling started, not when the provider was last seen. */
const lastSeenAt = sql<Date | null>`CASE
  WHEN ${isStreaming} THEN now()
  WHEN ${providerInventory.inventory} <> '{}'::jsonb THEN ${providerIncidents.startedAt}
END`.mapWith(providerIncidents.startedAt);

@singleton()
export class ProviderStateRepository {
  readonly #driver: DbDriver;

  constructor(driver: DbDriver) {
    this.#driver = driver;
  }

  async findProviderStates({ owners }: { owners?: string[] } = {}): Promise<ProviderStateRow[]> {
    const rows = await this.#driver
      .getDb()
      .select({
        owner: providerInventory.owner,
        hostUri: providerInventory.hostUri,
        isOnline: providerInventory.isOnline,
        isOnlineSince: providerInventory.isOnlineSince,
        lastSeenAt,
        akashVersion: providerInventory.akashVersion,
        cosmosSdkVersion: providerInventory.cosmosSdkVersion,
        ip: providerInventory.ip,
        ipRegion: providerInventory.ipRegion,
        ipRegionCode: providerInventory.ipRegionCode,
        ipCountry: providerInventory.ipCountry,
        ipCountryCode: providerInventory.ipCountryCode,
        ipLat: providerInventory.ipLat,
        ipLon: providerInventory.ipLon,
        cluster: providerInventory.inventory
      })
      .from(providerInventory)
      .leftJoin(providerIncidents, and(eq(providerIncidents.provider, providerInventory.owner), isNull(providerIncidents.endedAt)))
      .where(owners ? inArray(providerInventory.owner, owners) : undefined)
      .orderBy(asc(providerInventory.owner));

    return rows.map(row => ({ ...row, cluster: row.cluster as ClusterState }));
  }

  /** One row per host: providers sharing a host report the same cluster, and the most recently stored owner stands for it. */
  async findStreamingClustersByHost({ auditedByAnyOf }: { auditedByAnyOf?: string[] } = {}): Promise<OnlineClusterRow[]> {
    const rows = await this.#driver
      .getDb()
      .selectDistinctOn([providerInventory.hostUri], {
        owner: providerInventory.owner,
        hostUri: providerInventory.hostUri,
        cluster: providerInventory.inventory
      })
      .from(providerInventory)
      .where(and(isStreaming, auditedByAnyOf ? arrayOverlaps(providerInventory.auditedBy, auditedByAnyOf) : undefined))
      .orderBy(asc(providerInventory.hostUri), desc(providerInventory.createdAt), asc(providerInventory.owner));

    return rows.map(row => ({ ...row, cluster: row.cluster as ClusterState }));
  }
}
