import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { decFromString } from "@src/akash/dec";
import type { NetworkContribution } from "@src/akash/network-delta";
import { Leases } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

export interface ActiveLeaseExpiryRow {
  height: string;
  leaseCount: string;
  cpuUnits: string;
  gpuUnits: string;
  memoryBytes: string;
  ephemeralStorageBytes: string;
  persistentStorageBytes: string;
  uaktRate: string;
  uusdcRate: string;
  uactRate: string;
}

export function activeLeaseFilter(height: number): SQL {
  return sql`${Leases.closedHeight} IS NULL AND ${Leases.predictedClosedHeight} > ${height}`;
}

/** The leases active after `height`, grouped by the predicted close height at which each drops out of the aggregates. */
export async function selectActiveLeaseExpiries(tx: ChainTransaction, height: number): Promise<ActiveLeaseExpiryRow[]> {
  const priceIn = (denom: string) => sql<string>`COALESCE(SUM(${Leases.price}) FILTER (WHERE ${Leases.denom} = ${denom}), 0)::text`;
  return await tx
    .select({
      height: sql<string>`${Leases.predictedClosedHeight}::text`,
      leaseCount: sql<string>`COUNT(*)::text`,
      cpuUnits: sql<string>`SUM(${Leases.cpuUnits})::text`,
      gpuUnits: sql<string>`SUM(${Leases.gpuUnits})::text`,
      memoryBytes: sql<string>`SUM(${Leases.memoryBytes})::text`,
      ephemeralStorageBytes: sql<string>`SUM(${Leases.ephemeralStorageBytes})::text`,
      persistentStorageBytes: sql<string>`SUM(${Leases.persistentStorageBytes})::text`,
      uaktRate: priceIn("uakt"),
      uusdcRate: priceIn("uusdc"),
      uactRate: priceIn("uact")
    })
    .from(Leases)
    .where(activeLeaseFilter(height))
    .groupBy(Leases.predictedClosedHeight);
}

export function expiryRowToContribution(row: ActiveLeaseExpiryRow): NetworkContribution {
  const rates: [string, bigint][] = [
    ["uakt", decFromString(row.uaktRate)],
    ["uusdc", decFromString(row.uusdcRate)],
    ["uact", decFromString(row.uactRate)]
  ];
  return {
    leaseCount: Number(row.leaseCount),
    cpuUnits: Number(row.cpuUnits),
    gpuUnits: Number(row.gpuUnits),
    memoryBytes: Number(row.memoryBytes),
    ephemeralStorageBytes: Number(row.ephemeralStorageBytes),
    persistentStorageBytes: Number(row.persistentStorageBytes),
    rateByDenom: new Map(rates.filter(([, rate]) => rate !== 0n))
  };
}
