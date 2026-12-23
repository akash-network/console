import { lt } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, ActiveAccountCounts, ActiveAccountDays, Blocks, NetworkRollups, Transactions } from "@src/db/schema";
import { ActiveAccountsJob } from "@src/jobs/active-accounts/active-accounts.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const BLOCKS_PER_DAY = 10;

describe(ActiveAccountsJob.name, () => {
  it("counts each day's signers once, however many transactions they sign", async () => {
    const { run, readCounts } = await setup({ days: 2, signers: { 1: [["alice"], ["alice", "bob"]], 2: [["alice"], ["carol"], ["carol"]] } });

    await run();

    expect(await readCounts()).toEqual([
      { day: "2026-10-01", daily: 2, weekly: 2, monthly: 2, firstSeen: 2 },
      { day: "2026-10-02", daily: 2, weekly: 3, monthly: 3, firstSeen: 1 }
    ]);
  });

  it("keeps an account in the week and the month until they have passed", async () => {
    const { run, readCounts } = await setup({ days: 32, signers: { 1: [["alice"]], 32: [["alice"]] } });

    await run();

    const counts = await readCounts();
    expect(counts.map(({ weekly }) => weekly)).toEqual([...Array(7).fill(1), ...Array(24).fill(0), 1]);
    expect(counts.map(({ monthly }) => monthly)).toEqual([...Array(30).fill(1), 0, 1]);
    expect(counts.map(({ firstSeen }) => firstSeen)).toEqual([1, ...Array(31).fill(0)]);
  });

  it("gives the same counts whatever the size of its steps", async () => {
    const signers = { 1: [["alice"]], 3: [["bob"]], 4: [["alice"]], 6: [["bob", "carol"]] };
    const whole = await setup({ days: 6, signers });
    await whole.run();
    const expected = await whole.readCounts();

    const stepwise = await setup({ days: 6, signers });
    await stepwise.run(2);

    expect(await stepwise.readCounts()).toEqual(expected);
    expect(stepwise.logger.info).toHaveBeenCalledTimes(3);
    expect(stepwise.logger.info).toHaveBeenLastCalledWith({ event: "ACTIVE_ACCOUNTS_FOLDED", firstDay: "2026-10-05", lastDay: "2026-10-06" });
  });

  it("leaves out a day that has not closed and folds it once it has", async () => {
    const { run, readCounts, closeDay } = await setup({ days: 1, signers: { 1: [["alice"]], 2: [["bob"]] } });
    await run();
    expect((await readCounts()).map(({ day }) => day)).toEqual(["2026-10-01"]);

    await closeDay(2);
    await run();

    expect(await readCounts()).toEqual([
      { day: "2026-10-01", daily: 1, weekly: 1, monthly: 1, firstSeen: 1 },
      { day: "2026-10-02", daily: 1, weekly: 2, monthly: 2, firstSeen: 1 }
    ]);
  });

  it("gives the first rollup only its own day's signers when the chain is older than it", async () => {
    const { run, readCounts, db } = await setup({ days: 3, signers: { 1: [["alice"]], 2: [["alice", "bob"]], 3: [["carol"]] } });
    await db.delete(NetworkRollups).where(lt(NetworkRollups.date, "2026-10-02"));

    await run();

    expect(await readCounts()).toEqual([
      { day: "2026-10-02", daily: 2, weekly: 2, monthly: 2, firstSeen: 2 },
      { day: "2026-10-03", daily: 1, weekly: 3, monthly: 3, firstSeen: 1 }
    ]);
  });

  it("does nothing once every closed day is folded", async () => {
    const { run, db } = await setup({ days: 1, signers: { 1: [["alice"]] } });
    await run();
    const transaction = vi.spyOn(db, "transaction");

    await run();

    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRestore();
  });

  it("stops between steps once the run is aborted", async () => {
    const { job, readCounts } = await setup({ days: 2, signers: { 1: [["alice"]] } });
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");
    expect(await readCounts()).toEqual([]);
  });

  async function setup(input: { days: number; signers: Record<number, string[][]> }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [ActiveAccountDays, ActiveAccountCounts, NetworkRollups, Transactions, Accounts, Blocks]) {
      await db.delete(table);
    }

    const closeDay = async (day: number) => {
      await db.insert(NetworkRollups).values(buildRollup(day));
      await db.insert(Blocks).values([buildBlock((day - 1) * BLOCKS_PER_DAY + 1, day, 0), buildBlock(day * BLOCKS_PER_DAY, day, 23)]);
    };
    for (let day = 1; day <= input.days; day++) await closeDay(day);

    const transactions = Object.entries(input.signers).flatMap(([day, signersByTx]) =>
      signersByTx.map((addresses, index) => buildTransaction(Number(day), index, addresses))
    );
    await db.insert(Accounts).values([{ address: "alice" }, { address: "bob" }, { address: "carol" }]);
    await db.insert(Transactions).values(transactions);

    const logger = mock<LoggerService>();
    const job = new ActiveAccountsJob(db, logger);
    return {
      job,
      db,
      logger,
      closeDay,
      run: (batchDays?: number) => job.run(new AbortController().signal, batchDays),
      readCounts: () => db.select().from(ActiveAccountCounts).orderBy(ActiveAccountCounts.day)
    };
  }

  function buildTransaction(day: number, index: number, addresses: string[]) {
    return {
      height: index === 0 ? (day - 1) * BLOCKS_PER_DAY + 1 : day * BLOCKS_PER_DAY,
      index,
      hash: Buffer.from(`${day}-${index}`),
      code: index,
      gasUsed: 1,
      gasWanted: 1,
      fee: [],
      signers: addresses.map(address => ({ address, sequence: "1" }))
    };
  }

  function buildBlock(height: number, day: number, hour: number) {
    return { height, datetime: new Date(Date.UTC(2026, 9, day, hour)), hash: Buffer.from([height]), proposerAddress: "AA", txCount: 0 };
  }

  function buildRollup(day: number) {
    const date = new Date(Date.UTC(2026, 9, day)).toISOString().slice(0, 10);
    return {
      date,
      closeHeight: day * BLOCKS_PER_DAY,
      closeAt: new Date(`${date}T23:59:59Z`),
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
