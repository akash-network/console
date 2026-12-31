import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TransactionFailureStatsService } from "@src/services/transaction-failure-stats/transaction-failure-stats.service";

const BID = "/akash.market.v1beta5.MsgCreateBid";
const SEND = "/cosmos.bank.v1beta1.MsgSend";

describe(TransactionFailureStatsService.name, () => {
  it("counts the failed transactions of the window by codespace, code and first message type, most frequent first", async () => {
    const { service } = await setup();

    const failures = await service.count({ from: new Date("2026-12-02T00:00:00Z"), to: new Date("2026-12-04T00:00:00Z") });

    expect(failures).toEqual([
      { codespace: "market", code: 5, messageType: BID, count: 2 },
      { codespace: "sdk", code: 11, messageType: SEND, count: 1 },
      { codespace: null, code: 2, messageType: null, count: 1 }
    ]);
  });

  it("leaves out the blocks before the window and from its end on", async () => {
    const { service } = await setup();

    expect(await service.count({ from: new Date("2026-12-03T00:00:00Z"), to: new Date("2026-12-03T00:00:01Z") })).toEqual([
      { codespace: "market", code: 5, messageType: BID, count: 1 }
    ]);
    expect(await service.count({ from: new Date("2026-12-10T00:00:00Z"), to: new Date("2026-12-11T00:00:00Z") })).toEqual([]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);

    const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
    await db
      .insert(Blocks)
      .values(days.map((day, index) => ({ height: index + 1, datetime: new Date(`${day}T00:00:00Z`), hash: Buffer.from(`0${index}`, "hex"), proposerAddress: "P", txCount: 1 })));
    const [bid, send] = await db.insert(MessageTypes).values([{ type: BID }, { type: SEND }]).returning();

    const transactions = [
      { height: 1, index: 0, code: 5, codespace: "market", typeId: bid.id },
      { height: 2, index: 0, code: 5, codespace: "market", typeId: bid.id },
      { height: 2, index: 1, code: 11, codespace: "sdk", typeId: send.id },
      { height: 2, index: 2, code: 0, codespace: null, typeId: send.id },
      { height: 2, index: 3, code: 2, codespace: null, typeId: null },
      { height: 3, index: 0, code: 5, codespace: "market", typeId: bid.id },
      { height: 4, index: 0, code: 11, codespace: "sdk", typeId: send.id }
    ];
    await db
      .insert(Transactions)
      .values(
        transactions.map(({ height, index, code, codespace }) => ({ height, index, code, codespace, hash: Buffer.from(`${height}${index}`, "hex"), gasUsed: 1, gasWanted: 1, fee: [] }))
      );
    await db.insert(Messages).values(
      transactions.flatMap(({ height, index, typeId }) =>
        typeId === null
          ? []
          : [
              { height, txIndex: index, index: 0, typeId },
              { height, txIndex: index, index: 1, typeId: send.id }
            ]
      )
    );

    return { service: new TransactionFailureStatsService(db) };
  }
});
