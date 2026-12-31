import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import type { BlockEventLog } from "@src/db/schema";
import { BlockEvents, Blocks, DeploymentEvents, EventTypes, IndexerState, Messages, Transactions } from "@src/db/schema";
import { encodeEventLog } from "@src/events/event-log-codec";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { WalletFreezesService } from "@src/services/wallet-freezes/wallet-freezes.service";

const WALLET_FROZEN = "akash.hold.v1.EventPendingWalletAdded";
const COIN_SPENT = "coin_spent";

describe(WalletFreezesService.name, () => {
  it("counts every wallet a successful transaction froze, several in one transaction included", async () => {
    const { service } = await setup();

    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 14 })).toBe(4);
  });

  it("leaves out the wallets an upgrade froze in the block's own events", async () => {
    const { service } = await setup();

    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 10 })).toBe(0);
  });

  it("leaves out a failed transaction's freeze", async () => {
    const { service } = await setup();

    expect(await service.countFrozenByTransactions({ firstHeight: 12, lastHeight: 12 })).toBe(1);
  });

  it("counts both the first and the last block of the range", async () => {
    const { service } = await setup();

    expect(await service.countFrozenByTransactions({ firstHeight: 11, lastHeight: 13 })).toBe(4);
    expect(await service.countFrozenByTransactions({ firstHeight: 12, lastHeight: 12 })).toBe(1);
    expect(await service.countFrozenByTransactions({ firstHeight: 13, lastHeight: 14 })).toBe(1);
    expect(await service.countFrozenByTransactions({ firstHeight: 14, lastHeight: 14 })).toBe(0);
  });

  it("counts nothing on a chain that has frozen no wallet yet", async () => {
    const { service, db } = await setup();
    await db.delete(BlockEvents);
    await db.delete(EventTypes);

    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 14 })).toBe(0);
  });

  it("answers null for a last block that is not indexed yet", async () => {
    const { service } = await setup();

    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 15 })).toBeNull();
  });

  it("answers null while an event log replay has not reached the last block", async () => {
    const { service, db } = await setup();
    await db.insert(IndexerState).values({ stream: "replay:events", lastHeight: 12, updatedAt: new Date("2026-12-15T00:00:00Z") });

    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 13 })).toBeNull();
    expect(await service.countFrozenByTransactions({ firstHeight: 10, lastHeight: 12 })).toBe(3);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(DeploymentEvents);
    await db.delete(BlockEvents);
    await db.delete(EventTypes);
    await db.delete(Messages);
    await db.delete(Transactions);
    await db.delete(Blocks);

    await db.insert(Blocks).values(
      [10, 11, 12, 13, 14].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-12-09T00:00:00Z") + height * 6000),
        hash: Buffer.from(`aa${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    const transactions: [number, number, number][] = [
      [11, 0, 0],
      [11, 1, 0],
      [12, 0, 5],
      [12, 1, 0],
      [13, 0, 0],
      [14, 0, 0]
    ];
    await db
      .insert(Transactions)
      .values(
        transactions.map(([height, index, code]) => ({
          height,
          index,
          hash: Buffer.from(`${height}0${index}`, "hex"),
          code,
          gasUsed: 1,
          gasWanted: 1,
          fee: []
        }))
      );

    const eventTypes = await db
      .insert(EventTypes)
      .values([{ type: WALLET_FROZEN }, { type: COIN_SPENT }])
      .returning();
    const typeIdsOf = (log: BlockEventLog) => {
      const types = new Set([...log.block, ...log.transactions.flatMap(transaction => transaction.events)].map(event => event.type));
      return eventTypes.filter(eventType => types.has(eventType.type)).map(eventType => eventType.id);
    };
    const logs: [number, BlockEventLog][] = [
      [10, { block: [frozen(0), frozen(1)], transactions: [] }],
      [
        11,
        {
          block: [],
          transactions: [
            { index: 0, events: [event(0, COIN_SPENT), frozen(1), frozen(2)] },
            { index: 1, events: [event(0, COIN_SPENT)] }
          ]
        }
      ],
      [
        12,
        {
          block: [],
          transactions: [
            { index: 0, events: [frozen(0)] },
            { index: 1, events: [frozen(0)] }
          ]
        }
      ],
      [13, { block: [], transactions: [{ index: 0, events: [frozen(0)] }] }],
      [14, { block: [], transactions: [{ index: 0, events: [event(0, COIN_SPENT)] }] }]
    ];
    await db.insert(BlockEvents).values(logs.map(([height, log]) => ({ height, typeIds: typeIdsOf(log), events: encodeEventLog(log) })));

    return { service: new WalletFreezesService(db), db };
  }

  function frozen(index: number): ExplorerEvent {
    return event(index, WALLET_FROZEN);
  }

  function event(index: number, type: string): ExplorerEvent {
    return { index, type, msgIndex: null, attributes: [] };
  }
});
