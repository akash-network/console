import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, SinkTotalsSnapshots, SinkTransfers } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { SinkBlockChanges, SinkTotals } from "@src/sink/sink-deriver";
import { SinkWriter } from "@src/sink/sink-writer.service";

const RECIPIENT = "CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v";
const MINTED = { height: 100, sequence: 1 };
const REFUNDED = { height: 100, sequence: 2 };

describe(SinkWriter.name, () => {
  it("follows each transfer from its creation to its settlement across batches", async () => {
    const { write, readTransfers, ownerAccountId } = await setup();

    await write(lifecycle().slice(0, 1));
    await write(lifecycle().slice(1));

    expect(await readTransfers()).toEqual([
      {
        ...MINTED,
        ownerAccountId,
        recipient: RECIPIENT,
        amount: "10000000",
        status: "minted",
        hasVoidOrder: false,
        statusHeight: 107,
        lastChangeHeight: 107,
        lastChangeOrdinal: 0
      },
      {
        ...REFUNDED,
        ownerAccountId,
        recipient: RECIPIENT,
        amount: "3000000",
        status: "refunded",
        hasVoidOrder: true,
        statusHeight: 140,
        lastChangeHeight: 140,
        lastChangeOrdinal: 0
      }
    ]);
  });

  it("changes nothing when earlier blocks are committed again", async () => {
    const { write, readTransfers, readTotals } = await setup();
    await write(lifecycle());
    const transfers = await readTransfers();
    const totals = await readTotals();

    await write(lifecycle().slice(0, 2));
    await write(lifecycle());

    expect(await readTransfers()).toEqual(transfers);
    expect(await readTotals()).toEqual(totals);
    expect(totals.map(row => [row.height, row.pendingCount, row.mintedCount, row.refundedCount])).toEqual([
      [100, 2, 0, 0],
      [107, 1, 1, 0],
      [140, 0, 1, 1]
    ]);
  });

  function lifecycle(): SinkBlockChanges[] {
    return [
      {
        height: 100,
        totals: sinkTotals({ pendingAmount: "13000000", pendingCount: 2 }),
        warnings: [],
        transferChanges: [
          { kind: "created", key: MINTED, owner: "akash1sinkowner", recipient: RECIPIENT, amount: "10000000", ordinal: 0 },
          { kind: "created", key: REFUNDED, owner: "akash1sinkowner", recipient: RECIPIENT, amount: "3000000", ordinal: 1 }
        ]
      },
      {
        height: 107,
        totals: sinkTotals({ pendingAmount: "3000000", pendingCount: 1, mintedAmount: "10000000", mintedCount: 1 }),
        warnings: [],
        transferChanges: [{ kind: "mintConfirmed", key: MINTED, ordinal: 0 }]
      },
      {
        height: 120,
        totals: null,
        warnings: [],
        transferChanges: [
          { kind: "voidOrdered", key: REFUNDED, ordinal: 0 },
          { kind: "voidConfirmed", key: REFUNDED, ordinal: 1 }
        ]
      },
      {
        height: 140,
        totals: sinkTotals({ mintedAmount: "10000000", mintedCount: 1, refundedAmount: "3000000", refundedCount: 1 }),
        warnings: [],
        transferChanges: [{ kind: "refunded", key: REFUNDED, ordinal: 0 }]
      }
    ];
  }

  function sinkTotals(overrides: Partial<SinkTotals>): SinkTotals {
    return {
      pendingAmount: "0",
      pendingCount: 0,
      mintedAmount: "0",
      mintedCount: 0,
      voidedAmount: "0",
      voidedCount: 0,
      refundPendingAmount: "0",
      refundPendingCount: 0,
      refundedAmount: "0",
      refundedCount: 0,
      ...overrides
    };
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    await db.delete(SinkTotalsSnapshots);
    const [account] = await db.insert(Accounts).values({ address: "akash1sinkowner" }).returning();
    const writer = container.resolve(SinkWriter);
    const accountIds = new Map([["akash1sinkowner", account.id]]);

    return {
      ownerAccountId: account.id,
      write: (blocks: SinkBlockChanges[]) => db.transaction(tx => writer.write(tx, blocks, accountIds)),
      readTransfers: () => db.select().from(SinkTransfers).orderBy(SinkTransfers.height, SinkTransfers.sequence),
      readTotals: () => db.select().from(SinkTotalsSnapshots).orderBy(SinkTotalsSnapshots.height)
    };
  }
});
