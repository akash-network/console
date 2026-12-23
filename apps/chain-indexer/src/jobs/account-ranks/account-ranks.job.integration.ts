import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import {
  AccountBalances,
  AccountDistribution,
  AccountRanks,
  Accounts,
  Blocks,
  Delegations,
  IndexerState,
  UnbondingDelegations,
  Validators
} from "@src/db/schema";
import { AccountRanksJob } from "@src/jobs/account-ranks/account-ranks.job";
import { deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";
import { replayStream } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const AKT = 1_000_000;

describe(AccountRanksJob.name, () => {
  it("ranks accounts by all the AKT they hold, wherever it is", async () => {
    const { job, readRanks } = await setup({
      balances: { alice: 5 * AKT, bob: 20 * AKT, carol: 1 },
      delegations: { alice: [300, 1], carol: [0, 7] },
      unbonding: { alice: [2 * AKT, 3 * AKT] }
    });

    await job.run();

    expect(await readRanks()).toEqual([
      { rank: 1, address: "bob", available: "20000000", delegated: "0", unbonding: "0", total: "20000000" },
      { rank: 2, address: "alice", available: "5000000", delegated: "151", unbonding: "5000000", total: "10000151" },
      { rank: 3, address: "carol", available: "1", delegated: "7", unbonding: "0", total: "8" }
    ]);
  });

  it("counts the stake with its delegators and not again in the staking pools", async () => {
    const { job, readRanks } = await setup({
      balances: {
        [deriveModuleAddress("bonded_tokens_pool", "akash")]: 90 * AKT,
        [deriveModuleAddress("not_bonded_tokens_pool", "akash")]: 80 * AKT,
        alice: 3
      },
      delegations: {},
      unbonding: {}
    });

    await job.run();

    expect((await readRanks()).map(({ address }) => address)).toEqual(["alice"]);
  });

  it("leaves out other tokens and accounts without AKT", async () => {
    const { job, db, accountIds, readRanks } = await setup({ balances: { alice: 0, bob: 9 }, delegations: {}, unbonding: {} });
    await db.insert(AccountBalances).values({ accountId: accountIds.alice, denom: "uact", amount: "500" });

    await job.run();

    expect((await readRanks()).map(({ address }) => address)).toEqual(["bob"]);
  });

  it("puts every account in the group of its size, those too small to be ranked included", async () => {
    const { job, readRanks, readDistribution, logger } = await setup({
      balances: { alice: 1, bob: AKT - 1, carol: AKT, dave: 99 * AKT, erin: 2_000_000 * AKT },
      delegations: {},
      unbonding: {}
    });

    await job.run(2);

    expect((await readRanks()).map(({ address }) => address)).toEqual(["erin", "dave"]);
    expect(await readDistribution()).toEqual([
      {
        id: 1,
        height: 12,
        time: new Date("2026-12-20T00:00:12Z"),
        groups: [
          { minimum: "0", accounts: 2, amount: "1000000" },
          { minimum: "1000000", accounts: 1, amount: "1000000" },
          { minimum: "10000000", accounts: 1, amount: "99000000" },
          { minimum: "100000000", accounts: 0, amount: "0" },
          { minimum: "1000000000", accounts: 0, amount: "0" },
          { minimum: "10000000000", accounts: 0, amount: "0" },
          { minimum: "100000000000", accounts: 0, amount: "0" },
          { minimum: "1000000000000", accounts: 1, amount: "2000000000000" }
        ]
      }
    ]);
    expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_RANKS_WRITTEN", height: 12, accounts: 5 });
  });

  it("replaces the ranks of the run before", async () => {
    const { job, db, accountIds, readRanks, readDistribution } = await setup({ balances: { alice: 5, bob: 4 }, delegations: {}, unbonding: {} });
    await job.run();
    await db.delete(AccountBalances);
    await db.insert(AccountBalances).values({ accountId: accountIds.bob, denom: "uakt", amount: "6" });
    await db.insert(Blocks).values(blockAt(13));

    await job.run();

    expect((await readRanks()).map(({ rank, address, total }) => [rank, address, total])).toEqual([[1, "bob", "6"]]);
    expect((await readDistribution()).map(({ height }) => height)).toEqual([13]);
  });

  it("keeps the last ranks while the balances are being replayed", async () => {
    const { job, db, readRanks, logger } = await setup({ balances: { alice: 5 }, delegations: {}, unbonding: {} });
    await job.run();
    await db.delete(AccountBalances);
    await db.insert(IndexerState).values({ stream: replayStream("balance"), lastHeight: 1, updatedAt: new Date() });

    await job.run();

    expect((await readRanks()).map(({ address }) => address)).toEqual(["alice"]);
    expect(logger.info).toHaveBeenLastCalledWith({ event: "ACCOUNT_RANKS_SKIPPED_DURING_REPLAY" });
  });

  it("writes no distribution while no account holds AKT", async () => {
    const { job, readDistribution, logger } = await setup({ balances: {}, delegations: {}, unbonding: {} });

    await job.run();

    expect(await readDistribution()).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith({ event: "ACCOUNT_RANKS_EMPTY" });
  });

  async function setup(input: {
    balances: Record<string, number>;
    delegations: Record<string, [atSlashedToHalf: number, atSound: number]>;
    unbonding: Record<string, number[]>;
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [AccountRanks, AccountDistribution, AccountBalances, Delegations, UnbondingDelegations, Validators, IndexerState, Accounts, Blocks]) {
      await db.delete(table);
    }

    const addresses = ["alice", "bob", "carol", ...Object.keys(input.balances)];
    const accounts = await db
      .insert(Accounts)
      .values([...new Set(addresses)].map(address => ({ address })))
      .returning();
    const accountIds = Object.fromEntries(accounts.map(({ id, address }) => [address, id]));

    await db.insert(Blocks).values([blockAt(11), blockAt(12)]);
    await db.insert(Validators).values([
      { operatorAddress: "slashed", tokens: "500", delegatorShares: "1000" },
      { operatorAddress: "sound", tokens: "1000", delegatorShares: "1000" },
      { operatorAddress: "empty", tokens: "0", delegatorShares: "0" }
    ]);

    const balances = Object.entries(input.balances).map(([address, amount]) => ({ accountId: accountIds[address], denom: "uakt", amount: String(amount) }));
    if (balances.length > 0) await db.insert(AccountBalances).values(balances);
    for (const [address, [slashed, sound]] of Object.entries(input.delegations)) {
      await db.insert(Delegations).values([
        { delegatorAccountId: accountIds[address], validatorOperatorAddress: "slashed", shares: `${slashed}.9` },
        { delegatorAccountId: accountIds[address], validatorOperatorAddress: "sound", shares: `${sound}.9` }
      ]);
    }
    for (const [address, amounts] of Object.entries(input.unbonding)) {
      await db.insert(UnbondingDelegations).values(
        amounts.map((amount, index) => ({
          delegatorAccountId: accountIds[address],
          validatorOperatorAddress: "sound",
          creationHeight: index,
          completionTime: new Date("2027-01-01T00:00:00Z"),
          initialBalance: "9999999999",
          balance: String(amount)
        }))
      );
    }
    const logger = mock<LoggerService>();

    return {
      job: new AccountRanksJob(db, logger),
      db,
      logger,
      accountIds,
      readRanks: () =>
        db
          .select({
            rank: AccountRanks.rank,
            address: Accounts.address,
            available: AccountRanks.available,
            delegated: AccountRanks.delegated,
            unbonding: AccountRanks.unbonding,
            total: AccountRanks.total
          })
          .from(AccountRanks)
          .innerJoin(Accounts, eq(Accounts.id, AccountRanks.accountId))
          .orderBy(AccountRanks.rank),
      readDistribution: () => db.select().from(AccountDistribution)
    };
  }

  function blockAt(height: number) {
    return { height, datetime: new Date(Date.UTC(2026, 11, 20, 0, 0, height)), hash: Buffer.from([height]), proposerAddress: "AA", txCount: 0 };
  }
});
