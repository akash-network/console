import { desc, lt } from "drizzle-orm";
import { singleton } from "tsyringe";

import type { BmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import { insertChunked } from "@src/db/insert-chunked";
import { BmeSupplyTotals } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

type SupplyTotalsRow = typeof BmeSupplyTotals.$inferInsert;

interface SupplyTotals {
  vaultUakt: bigint;
  totalUaktBurnedForUact: bigint;
  totalUactMinted: bigint;
  totalUactBurnedForUakt: bigint;
  totalUaktReminted: bigint;
}

const NO_SUPPLY: SupplyTotals = { vaultUakt: 0n, totalUaktBurnedForUact: 0n, totalUactMinted: 0n, totalUactBurnedForUakt: 0n, totalUaktReminted: 0n };

/**
 * Appends the BME supply totals inside the block transaction. Each batch seeds from the last row below it, as the
 * balance ledger does, so re-committing a block recomputes the same totals and the conflict-ignoring insert drops them.
 */
@singleton()
export class BmeSupplyWriter {
  async write(tx: ChainTransaction, deltas: BmeSupplyDelta[]): Promise<void> {
    if (deltas.length === 0) {
      return;
    }

    let totals = await this.#readTotalsBelow(tx, deltas[0].height);
    const rows = deltas.map(delta => {
      totals = applySupplyDelta(totals, delta);
      return toRow(delta.height, totals);
    });

    await insertChunked(tx, BmeSupplyTotals, rows);
  }

  async #readTotalsBelow(tx: ChainTransaction, height: number): Promise<SupplyTotals> {
    const [latest] = await tx.select().from(BmeSupplyTotals).where(lt(BmeSupplyTotals.height, height)).orderBy(desc(BmeSupplyTotals.height)).limit(1);
    if (!latest) {
      return NO_SUPPLY;
    }
    return {
      vaultUakt: BigInt(latest.vaultUakt),
      totalUaktBurnedForUact: BigInt(latest.totalUaktBurnedForUact),
      totalUactMinted: BigInt(latest.totalUactMinted),
      totalUactBurnedForUakt: BigInt(latest.totalUactBurnedForUakt),
      totalUaktReminted: BigInt(latest.totalUaktReminted)
    };
  }
}

function applySupplyDelta(totals: SupplyTotals, delta: BmeSupplyDelta): SupplyTotals {
  return {
    vaultUakt: delta.vaultUaktReported ?? totals.vaultUakt + delta.uaktBurnedForUact - delta.uaktReminted + delta.vaultUaktFunded,
    totalUaktBurnedForUact: totals.totalUaktBurnedForUact + delta.uaktBurnedForUact,
    totalUactMinted: totals.totalUactMinted + delta.uactMinted,
    totalUactBurnedForUakt: totals.totalUactBurnedForUakt + delta.uactBurnedForUakt,
    totalUaktReminted: totals.totalUaktReminted + delta.uaktReminted
  };
}

function toRow(height: number, totals: SupplyTotals): SupplyTotalsRow {
  return {
    height,
    vaultUakt: totals.vaultUakt.toString(),
    totalUaktBurnedForUact: totals.totalUaktBurnedForUact.toString(),
    totalUactMinted: totals.totalUactMinted.toString(),
    totalUactBurnedForUakt: totals.totalUactBurnedForUakt.toString(),
    totalUaktReminted: totals.totalUaktReminted.toString()
  };
}
