import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, Messages, MessageTypes, NetworkRollups, NetworkState, Transactions, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { BlockQueryService } from "@src/services/block-query/block-query.service";

const ALICE_PROPOSER = {
  address: "PROPOSER-A",
  operatorAddress: "akashvaloper1a",
  accountAddress: "akash1a",
  moniker: "Alice",
  avatarUrl: "https://keybase.example/alice.png"
};

describe(BlockQueryService.name, () => {
  it("lists the most recent blocks newest first with their proposer resolved to a validator", async () => {
    const { service } = await setup();

    const blocks = await service.list({ limit: 2 });

    expect(blocks).toEqual([
      {
        height: 3,
        datetime: "2026-08-11T00:00:12.000Z",
        hash: "AA03",
        proposer: { address: "PROPOSER-B", operatorAddress: null, accountAddress: null, moniker: null, avatarUrl: null },
        transactionCount: 0,
        totalTransactionCount: 9
      },
      {
        height: 2,
        datetime: "2026-08-11T00:00:06.000Z",
        hash: "AA02",
        proposer: ALICE_PROPOSER,
        transactionCount: 2,
        totalTransactionCount: 9
      }
    ]);
  });

  it("counts the transactions of blocks the network state has not aggregated yet", async () => {
    const { service } = await setup({ lastAggregatedHeight: 1, totalTxCount: 7 });

    const blocks = await service.list({ limit: 3 });

    expect(blocks.map(block => [block.height, block.totalTransactionCount])).toEqual([
      [3, 9],
      [2, 9],
      [1, 7]
    ]);
  });

  it("counts from the first block when no network state exists", async () => {
    const { service } = await setup({ lastAggregatedHeight: null });

    const blocks = await service.list({ limit: 3 });

    expect(blocks.map(block => block.totalTransactionCount)).toEqual([2, 2, 0]);
  });

  it("lists the blocks below a height with the count as of each, not as of the newest block", async () => {
    const { service } = await setup();

    const blocks = await service.list({ limit: 5, before: 3 });

    expect(blocks.map(block => [block.height, block.totalTransactionCount])).toEqual([
      [2, 2],
      [1, 0]
    ]);
  });

  it("counts an older block's transactions from the last day that closed before it", async () => {
    const { service, db } = await setup();
    await db
      .insert(NetworkRollups)
      .values([buildRollup({ date: "2026-08-09", closeHeight: 0, totalTxCount: 50 }), buildRollup({ date: "2026-08-10", closeHeight: 1, totalTxCount: 100 })]);

    const blocks = await service.list({ limit: 1, before: 3 });

    expect(blocks.map(block => [block.height, block.totalTransactionCount])).toEqual([[2, 102]]);
  });

  it("lists nothing below the first block", async () => {
    const { service } = await setup();

    expect(await service.list({ limit: 5, before: 1 })).toEqual([]);
  });

  it("lists nothing before any block is indexed", async () => {
    const { service, db } = await setup();
    await db.delete(Messages);
    await db.delete(Transactions);
    await db.delete(Blocks);

    expect(await service.list({ limit: 5 })).toEqual([]);
  });

  it("returns a block with its transactions, their error and memo, and each message's type and amount by height", async () => {
    const { service } = await setup();

    const block = await service.getByHeight(2);

    expect(block).toEqual({
      height: 2,
      datetime: "2026-08-11T00:00:06.000Z",
      hash: "AA02",
      parentHash: "AA01",
      proposer: ALICE_PROPOSER,
      transactionCount: 2,
      transactions: [
        {
          index: 0,
          hash: "BB00",
          code: 0,
          error: null,
          gasUsed: 100,
          gasWanted: 200,
          fee: [{ denom: "uakt", amount: "5" }],
          memo: "rent",
          messages: [
            { index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "250" } },
            { index: 1, type: "/akash.deployment.v1beta4.MsgCreateDeployment", amount: null }
          ]
        },
        { index: 1, hash: "BB01", code: 5, error: "out of gas", gasUsed: 50, gasWanted: 60, fee: [], memo: null, messages: [] }
      ]
    });
  });

  it("returns null for a height that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByHeight(99)).toBeNull();
  });

  async function setup(input: { lastAggregatedHeight?: number | null; totalTxCount?: number } = {}) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkState);
    await db.delete(NetworkRollups);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Validators);

    await db.insert(Validators).values({
      operatorAddress: "akashvaloper1a",
      accountAddress: "akash1a",
      hexAddress: "PROPOSER-A",
      moniker: "Alice",
      keybaseAvatarUrl: "https://keybase.example/alice.png"
    });
    const lastAggregatedHeight = input.lastAggregatedHeight === undefined ? 3 : input.lastAggregatedHeight;
    if (lastAggregatedHeight !== null) {
      await db
        .insert(NetworkState)
        .values({ id: 1, lastAggregatedHeight, lastAggregatedAt: new Date("2026-08-11T00:00:12Z"), totalTxCount: input.totalTxCount ?? 9 });
    }
    await db.insert(Blocks).values([
      { height: 1, datetime: new Date("2026-08-11T00:00:00Z"), hash: Buffer.from("aa01", "hex"), parentHash: null, proposerAddress: "PROPOSER-A", txCount: 0 },
      {
        height: 2,
        datetime: new Date("2026-08-11T00:00:06Z"),
        hash: Buffer.from("aa02", "hex"),
        parentHash: Buffer.from("aa01", "hex"),
        proposerAddress: "PROPOSER-A",
        txCount: 2
      },
      {
        height: 3,
        datetime: new Date("2026-08-11T00:00:12Z"),
        hash: Buffer.from("aa03", "hex"),
        parentHash: Buffer.from("aa02", "hex"),
        proposerAddress: "PROPOSER-B",
        txCount: 0
      }
    ]);
    await db.insert(Transactions).values([
      { height: 2, index: 0, hash: Buffer.from("bb00", "hex"), code: 0, gasUsed: 100, gasWanted: 200, fee: [{ denom: "uakt", amount: "5" }], memo: "rent" },
      { height: 2, index: 1, hash: Buffer.from("bb01", "hex"), code: 5, errorLog: "out of gas", gasUsed: 50, gasWanted: 60, fee: [] }
    ]);
    const [send, create] = await db
      .insert(MessageTypes)
      .values([{ type: "/cosmos.bank.v1beta1.MsgSend" }, { type: "/akash.deployment.v1beta4.MsgCreateDeployment" }])
      .returning();
    await db.insert(Messages).values([
      { height: 2, txIndex: 0, index: 1, typeId: create.id, body: null },
      { height: 2, txIndex: 0, index: 0, typeId: send.id, body: { amount: [{ denom: "uakt", amount: "250" }] } }
    ]);

    const service = container.resolve(BlockQueryService);
    return { service, db };
  }

  function buildRollup(input: { date: string; closeHeight: number; totalTxCount: number }): typeof NetworkRollups.$inferInsert {
    return {
      ...input,
      closeAt: new Date(`${input.date}T23:59:59Z`),
      activeLeaseCount: 0,
      totalLeaseCount: 0,
      dailyLeaseCount: 0,
      activeProviderCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUaktSpent: "0",
      totalUusdcSpent: "0",
      totalUactSpent: "0",
      dailyUaktSpent: "0",
      dailyUusdcSpent: "0",
      dailyUactSpent: "0"
    };
  }
});
