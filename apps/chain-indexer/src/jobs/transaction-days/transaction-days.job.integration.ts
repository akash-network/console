import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, Messages, MessageTypeDays, MessageTypes, NetworkRollups, TransactionDays, Transactions } from "@src/db/schema";
import { TransactionDaysJob } from "@src/jobs/transaction-days/transaction-days.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

import { buildNetworkRollup } from "@test/fakes/build-network-rollup";

const BLOCKS_PER_DAY = 10;

interface TransactionInput {
  code?: number;
  fee?: { denom: string; amount: string }[];
  types?: string[];
  gasWanted?: number;
}

describe(TransactionDaysJob.name, () => {
  it("adds up each day's transactions, failures, gas and fees", async () => {
    const { run, readDays } = await setup({
      1: [
        { fee: [{ denom: "uakt", amount: "9007199254740993" }] },
        { code: 5, fee: [{ denom: "uakt", amount: "2" }] },
        {
          fee: [
            { denom: "uact", amount: "7" },
            { denom: "uakt", amount: "1" }
          ]
        }
      ],
      2: [{}]
    });

    await run();

    expect(await readDays()).toEqual([
      {
        day: "2026-10-01",
        transactionCount: 3,
        failedCount: 1,
        gasUsed: 30,
        gasWanted: 60,
        fees: [
          { denom: "uact", amount: "7" },
          { denom: "uakt", amount: "9007199254740996" }
        ]
      },
      { day: "2026-10-02", transactionCount: 1, failedCount: 0, gasUsed: 10, gasWanted: 20, fees: [] }
    ]);
  });

  it("leaves out a fee that is not a number and keeps huge gas limits within what a number holds", async () => {
    const { run, readDays } = await setup({
      1: [
        { fee: [{ denom: "uakt", amount: "5" }], gasWanted: Number.MAX_SAFE_INTEGER },
        { fee: [{ denom: "uakt", amount: "NaN" }], gasWanted: Number.MAX_SAFE_INTEGER },
        { fee: [{ denom: "uact", amount: "-3 or so" }] }
      ]
    });

    await run();

    expect(await readDays()).toEqual([
      expect.objectContaining({ transactionCount: 3, gasWanted: Number.MAX_SAFE_INTEGER, fees: [{ denom: "uakt", amount: "5" }] })
    ]);
  });

  it("keeps a day without transactions", async () => {
    const { run, readDays, readTypes } = await setup({ 1: [] });

    await run();

    expect(await readDays()).toEqual([{ day: "2026-10-01", transactionCount: 0, failedCount: 0, gasUsed: 0, gasWanted: 0, fees: [] }]);
    expect(await readTypes()).toEqual([]);
  });

  it("counts a transaction once for each type of message in it", async () => {
    const { run, readTypes } = await setup({
      1: [{ types: ["send", "send", "vote"] }, { types: ["send"], code: 5 }],
      2: [{ types: ["vote"] }]
    });

    await run();

    expect(await readTypes()).toEqual([
      { day: "2026-10-01", type: "send", transactionCount: 2, failedCount: 1 },
      { day: "2026-10-01", type: "vote", transactionCount: 1, failedCount: 0 },
      { day: "2026-10-02", type: "vote", transactionCount: 1, failedCount: 0 }
    ]);
  });

  it("commits step by step and picks up after the last day it folded", async () => {
    const { run, readDays, closeDay, logger } = await setup({ 1: [{}], 2: [{}], 3: [{}] });

    await run(2);

    expect(logger.info).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenLastCalledWith({ event: "TRANSACTION_DAYS_FOLDED", firstDay: "2026-10-03", lastDay: "2026-10-03" });

    await closeDay(4, [{}, {}]);
    await run();

    expect((await readDays()).map(({ transactionCount }) => transactionCount)).toEqual([1, 1, 1, 2]);
  });

  it("does nothing once every closed day is folded", async () => {
    const { run, db } = await setup({ 1: [{}] });
    await run();
    const transaction = vi.spyOn(db, "transaction");

    await run();

    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
  });

  it("stops between steps once the run is aborted", async () => {
    const { job, readDays } = await setup({ 1: [{}] });
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");
    expect(await readDays()).toEqual([]);
  });

  async function setup(transactionsByDay: Record<number, TransactionInput[]>) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [MessageTypeDays, TransactionDays, NetworkRollups, Messages, MessageTypes, Transactions, Blocks]) {
      await db.delete(table);
    }
    const types = await db
      .insert(MessageTypes)
      .values([{ type: "send" }, { type: "vote" }])
      .returning();
    const nameOf = new Map(types.map(({ id, type }) => [id, type]));
    const idOf = new Map(types.map(({ id, type }) => [type, id]));

    const closeDay = async (day: number, transactions: TransactionInput[]) => {
      const heightOf = (index: number) => (index === 0 ? (day - 1) * BLOCKS_PER_DAY + 1 : day * BLOCKS_PER_DAY);
      await db.insert(NetworkRollups).values(buildNetworkRollup({ date: dateOf(day), closeHeight: day * BLOCKS_PER_DAY }));
      await db.insert(Blocks).values(
        [heightOf(0), heightOf(1)].map((height, position) => ({
          height,
          datetime: new Date(Date.UTC(2026, 9, day, position * 23)),
          hash: Buffer.from([height]),
          proposerAddress: "AA",
          txCount: 0
        }))
      );
      if (transactions.length === 0) return;

      await db.insert(Transactions).values(
        transactions.map(({ code = 0, fee = [], gasWanted = 20 }, index) => ({
          height: heightOf(index),
          index,
          hash: Buffer.from(`${day}-${index}`),
          code,
          gasUsed: 10,
          gasWanted,
          fee
        }))
      );
      const messages = transactions.flatMap(({ types: names = [] }, txIndex) =>
        names.map((name, index) => ({ height: heightOf(txIndex), txIndex, index, typeId: idOf.get(name)!, body: null }))
      );
      if (messages.length > 0) await db.insert(Messages).values(messages);
    };
    for (const [day, transactions] of Object.entries(transactionsByDay)) await closeDay(Number(day), transactions);

    const logger = mock<LoggerService>();
    const job = new TransactionDaysJob(db, logger);
    return {
      job,
      db,
      logger,
      closeDay,
      run: (batchDays?: number) => job.run(new AbortController().signal, batchDays),
      readDays: () => db.select().from(TransactionDays).orderBy(TransactionDays.day),
      readTypes: async () =>
        (await db.select().from(MessageTypeDays).orderBy(MessageTypeDays.day, MessageTypeDays.typeId)).map(({ typeId, ...row }) => ({
          ...row,
          type: nameOf.get(typeId)
        }))
    };
  }

  function dateOf(day: number) {
    return new Date(Date.UTC(2026, 9, day)).toISOString().slice(0, 10);
  }
});
