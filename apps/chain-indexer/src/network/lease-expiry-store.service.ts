import { and, gt, inArray, lte, sql } from "drizzle-orm";
import { singleton } from "tsyringe";

import { decFromString, decToString } from "@src/akash/dec";
import type { NetworkContribution } from "@src/akash/network-delta";
import { insertChunked } from "@src/db/insert-chunked";
import { NetworkLeaseExpiries } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

const RATE_COLUMN_BY_DENOM = { uakt: "uaktRate", uusdc: "uusdcRate", uact: "uactRate" } as const;

/** Reads and writes the schedule of when active leases drop out of the network aggregates, keyed by predicted close height. */
@singleton()
export class LeaseExpiryStore {
  /** Removes and returns the rows of the heights about to be aggregated, which the aggregation consumes. */
  async takeDue(tx: ChainTransaction, afterHeight: number, throughHeight: number): Promise<Map<bigint, NetworkContribution>> {
    const rows = await tx
      .delete(NetworkLeaseExpiries)
      .where(and(gt(NetworkLeaseExpiries.height, String(afterHeight)), lte(NetworkLeaseExpiries.height, String(throughHeight))))
      .returning();
    return new Map(rows.map(row => [BigInt(row.height), toContribution(row)]));
  }

  /** Adds `laterAdjustments` onto their heights and removes those that no longer hold a lease. */
  async addLater(tx: ChainTransaction, laterAdjustments: Map<bigint, NetworkContribution>): Promise<void> {
    const rows = [...laterAdjustments].map(([height, contribution]) => toRow(height, contribution));
    if (rows.length === 0) {
      return;
    }

    const upserted = await tx
      .insert(NetworkLeaseExpiries)
      .values(rows)
      .onConflictDoUpdate({
        target: NetworkLeaseExpiries.height,
        set: {
          leaseCount: sql`${NetworkLeaseExpiries.leaseCount} + excluded.lease_count`,
          cpuUnits: sql`${NetworkLeaseExpiries.cpuUnits} + excluded.cpu_units`,
          gpuUnits: sql`${NetworkLeaseExpiries.gpuUnits} + excluded.gpu_units`,
          memoryBytes: sql`${NetworkLeaseExpiries.memoryBytes} + excluded.memory_bytes`,
          ephemeralStorageBytes: sql`${NetworkLeaseExpiries.ephemeralStorageBytes} + excluded.ephemeral_storage_bytes`,
          persistentStorageBytes: sql`${NetworkLeaseExpiries.persistentStorageBytes} + excluded.persistent_storage_bytes`,
          uaktRate: sql`${NetworkLeaseExpiries.uaktRate} + excluded.uakt_rate`,
          uusdcRate: sql`${NetworkLeaseExpiries.uusdcRate} + excluded.uusdc_rate`,
          uactRate: sql`${NetworkLeaseExpiries.uactRate} + excluded.uact_rate`
        }
      })
      .returning({ height: NetworkLeaseExpiries.height, leaseCount: NetworkLeaseExpiries.leaseCount });

    const emptied = upserted.filter(row => row.leaseCount === 0).map(row => row.height);
    if (emptied.length > 0) {
      await tx.delete(NetworkLeaseExpiries).where(inArray(NetworkLeaseExpiries.height, emptied));
    }
  }

  async replaceAll(tx: ChainTransaction, expiries: Map<bigint, NetworkContribution>): Promise<void> {
    await tx.delete(NetworkLeaseExpiries);
    await insertChunked(
      tx,
      NetworkLeaseExpiries,
      [...expiries].map(([height, contribution]) => toRow(height, contribution)),
      { onConflictDoNothing: false }
    );
  }
}

function toContribution(row: typeof NetworkLeaseExpiries.$inferSelect): NetworkContribution {
  const rateByDenom = new Map<string, bigint>();
  for (const [denom, column] of Object.entries(RATE_COLUMN_BY_DENOM)) {
    const rate = decFromString(row[column]);
    if (rate !== 0n) {
      rateByDenom.set(denom, rate);
    }
  }
  return {
    leaseCount: row.leaseCount,
    cpuUnits: row.cpuUnits,
    gpuUnits: row.gpuUnits,
    memoryBytes: row.memoryBytes,
    ephemeralStorageBytes: row.ephemeralStorageBytes,
    persistentStorageBytes: row.persistentStorageBytes,
    rateByDenom
  };
}

function toRow(height: bigint, contribution: NetworkContribution): typeof NetworkLeaseExpiries.$inferInsert {
  return {
    height: height.toString(),
    leaseCount: contribution.leaseCount,
    cpuUnits: contribution.cpuUnits,
    gpuUnits: contribution.gpuUnits,
    memoryBytes: contribution.memoryBytes,
    ephemeralStorageBytes: contribution.ephemeralStorageBytes,
    persistentStorageBytes: contribution.persistentStorageBytes,
    uaktRate: decToString(contribution.rateByDenom.get("uakt") ?? 0n),
    uusdcRate: decToString(contribution.rateByDenom.get("uusdc") ?? 0n),
    uactRate: decToString(contribution.rateByDenom.get("uact") ?? 0n)
  };
}
