import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";

import { Accounts, BalanceChanges, Blocks, Transactions } from "@src/db/schema";
import type { ListAddressBalanceHistoryResponse } from "@src/http-schemas/address-balance-ledger.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressBalanceLedgerService } from "@src/services/address-balance-ledger/address-balance-ledger.service";

const ALICE = "akash1alice000000000000000000000000000000000";
const BOB = "akash1bob00000000000000000000000000000000000";
const NOBODY = "akash1nobody0000000000000000000000000000000";
const CAROL = "akash1carol00000000000000000000000000000000";

describe(AddressBalanceLedgerService.name, () => {
  describe("listHistory", () => {
    it("lists the address's changes newest first with their block time, transaction and counterparty", async () => {
      const { service } = await setup();

      const page = await service.listHistory(ALICE, { limit: 10 });

      expect(page.nextCursor).toBeNull();
      expect(page.changes).toEqual([
        {
          height: 30,
          datetime: "2026-12-03T00:00:00.000Z",
          txHash: "CC00",
          denom: "uakt",
          amount: "-25",
          balanceAfter: "79",
          reason: "transfer",
          counterparty: BOB
        },
        expect.objectContaining({ height: 30, amount: "-1", balanceAfter: "104", reason: "fee", counterparty: null }),
        expect.objectContaining({ height: 20, txHash: "BB00", denom: "uact", amount: "300", reason: "bme" }),
        expect.objectContaining({ height: 20, txHash: null, denom: "uakt", amount: "5", reason: "reward" }),
        expect.objectContaining({ height: 10, txHash: "AA00", denom: "uakt", amount: "100", reason: "transfer", counterparty: BOB })
      ]);
    });

    it("walks the whole history page by page through the cursor of each page", async () => {
      const { service } = await setup();

      const first = await service.listHistory(ALICE, { limit: 2 });
      const second = await service.listHistory(ALICE, { limit: 2, before: first.nextCursor! });
      const third = await service.listHistory(ALICE, { limit: 2, before: second.nextCursor! });

      expect(first.nextCursor).toBe("30-0");
      expect(second.changes.map(change => change.reason)).toEqual(["bme", "reward"]);
      expect(second.nextCursor).toBe("20-0");
      expect(third).toEqual({ changes: [expect.objectContaining({ height: 10 })], nextCursor: null });
    });

    it("lists only the changes of one denom", async () => {
      const { service } = await setup();

      const page = await service.listHistory(ALICE, { limit: 10, denom: "uact" });

      expect(page.changes.map(change => change.amount)).toEqual(["300"]);
    });

    it("lists only the changes with one reason, or in one direction", async () => {
      const { service } = await setup();

      expect(amountsOf(await service.listHistory(ALICE, { limit: 10, reason: "transfer" }))).toEqual(["-25", "100"]);
      expect(amountsOf(await service.listHistory(ALICE, { limit: 10, direction: "in" }))).toEqual(["300", "5", "100"]);
      expect(amountsOf(await service.listHistory(ALICE, { limit: 10, direction: "out" }))).toEqual(["-25", "-1"]);
      expect(await service.listHistory(ALICE, { limit: 10, reason: "transfer", direction: "in", denom: "uakt", to: "2026-12-02T00:00:00Z" })).toEqual({
        changes: [expect.objectContaining({ amount: "100" })],
        nextCursor: null
      });
    });

    it("pages through the matches of a filter", async () => {
      const { service } = await setup();

      const first = await service.listHistory(ALICE, { limit: 1, reason: "transfer" });
      const second = await service.listHistory(ALICE, { limit: 1, reason: "transfer", before: first.nextCursor! });

      expect([amountsOf(first), first.nextCursor]).toEqual([["-25"], "30-2"]);
      expect([amountsOf(second), second.nextCursor]).toEqual([["100"], null]);
    });

    it("stops looking for matches after a bounded number of changes and tells where to go on", async () => {
      const { service } = await setup();

      const first = await service.listHistory(ALICE, { limit: 10, reason: "transfer" }, 3);
      const second = await service.listHistory(ALICE, { limit: 10, reason: "transfer", before: first.nextCursor! }, 3);

      expect([amountsOf(first), first.nextCursor]).toEqual([["-25"], "20-1"]);
      expect([amountsOf(second), second.nextCursor]).toEqual([["100"], null]);
    });

    it("reads a page and the boundary its cursor resumes from in one read-only repeatable-read snapshot", async () => {
      const { service, db } = await setup();
      const transaction = vi.spyOn(db, "transaction");

      await service.listHistory(ALICE, { limit: 10, reason: "transfer" }, 3);

      expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
      transaction.mockRestore();
    });

    it("lists only the changes inside a window of block time, from inclusive to exclusive", async () => {
      const { service } = await setup();

      const page = await service.listHistory(ALICE, { limit: 10, from: "2026-12-02T00:00:00Z", to: "2026-12-03T00:00:00Z" });

      expect(page.changes.map(change => change.height)).toEqual([20, 20]);
    });

    it("lists nothing for a window that starts after the newest block", async () => {
      const { service } = await setup();

      expect(await service.listHistory(ALICE, { limit: 10, from: "2027-01-01T00:00:00Z" })).toEqual({ changes: [], nextCursor: null });
    });

    it("lists a genesis opening balance, which no block carries, without a block time", async () => {
      const { service } = await setup();

      const page = await service.listHistory(CAROL, { limit: 10 });

      expect(page.changes).toEqual([
        { height: 9, datetime: null, txHash: null, denom: "uakt", amount: "500", balanceAfter: "500", reason: "genesis", counterparty: null }
      ]);
    });

    it("lists nothing for an address the chain never touched", async () => {
      const { service } = await setup();

      expect(await service.listHistory(NOBODY, { limit: 10 })).toEqual({ changes: [], nextCursor: null });
    });
  });

  describe("summarize", () => {
    it("totals what the address received and sent per reason and denom inside the window", async () => {
      const { service } = await setup();

      const summary = await service.summarize(ALICE, { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-04T00:00:00Z") });

      expect(summary).toEqual({
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-04T00:00:00.000Z",
        totals: [
          { reason: "transfer", denom: "uakt", received: "100", sent: "25", net: "75", count: 2 },
          { reason: "fee", denom: "uakt", received: "0", sent: "1", net: "-1", count: 1 },
          { reason: "reward", denom: "uakt", received: "5", sent: "0", net: "5", count: 1 },
          { reason: "bme", denom: "uact", received: "300", sent: "0", net: "300", count: 1 }
        ]
      });
    });

    it("leaves out the changes outside the window", async () => {
      const { service } = await setup();

      const summary = await service.summarize(ALICE, { from: new Date("2026-12-02T00:00:00Z"), to: new Date("2026-12-03T00:00:00Z") });

      expect(summary.totals.map(total => total.reason)).toEqual(["reward", "bme"]);
    });

    it("totals nothing for an address the chain never touched", async () => {
      const { service } = await setup();

      const summary = await service.summarize(NOBODY, { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-04T00:00:00Z") });

      expect(summary).toEqual({ from: "2026-12-01T00:00:00.000Z", to: "2026-12-04T00:00:00.000Z", totals: [] });
    });
  });

  it("orders an address's changes off the account and height index, without sorting them", async () => {
    const { db, aliceId } = await setup();

    const plan = await db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const [{ "QUERY PLAN": explained }] = await tx.execute<{ "QUERY PLAN": unknown }>(sql`
        EXPLAIN (FORMAT JSON) SELECT height, event_index FROM cosmos.balance_changes
        WHERE account_id = ${aliceId} AND (height, event_index) < (30, 2) ORDER BY height DESC, event_index DESC LIMIT 51
      `);
      return JSON.stringify(explained);
    });

    expect(plan).toContain('"Index Name":"balance_changes_account_height_idx"');
    expect(plan).not.toContain('"Node Type":"Sort"');
  });

  function amountsOf(page: ListAddressBalanceHistoryResponse["data"]) {
    return page.changes.map(change => change.amount);
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BalanceChanges);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Accounts);

    const [alice, bob, carol] = await db
      .insert(Accounts)
      .values([{ address: ALICE }, { address: BOB }, { address: CAROL }])
      .returning();
    await db.insert(Blocks).values(
      [10, 20, 30].map((height, index) => ({
        height,
        datetime: new Date(Date.UTC(2026, 11, index + 1)),
        hash: Buffer.from([height]),
        parentHash: null,
        proposerAddress: "P",
        txCount: 1
      }))
    );
    await db.insert(Transactions).values([
      { height: 10, index: 0, hash: Buffer.from("aa00", "hex"), code: 0, gasUsed: 1, gasWanted: 2, fee: [] },
      { height: 20, index: 0, hash: Buffer.from("bb00", "hex"), code: 0, gasUsed: 1, gasWanted: 2, fee: [] },
      { height: 30, index: 0, hash: Buffer.from("cc00", "hex"), code: 0, gasUsed: 1, gasWanted: 2, fee: [] }
    ]);
    await db.insert(BalanceChanges).values([
      { accountId: carol.id, denom: "uakt", delta: "500", balanceAfter: "500", reason: "genesis", height: 9, txIndex: null, eventIndex: 0 },
      {
        accountId: alice.id,
        denom: "uakt",
        delta: "100",
        balanceAfter: "100",
        reason: "transfer",
        height: 10,
        txIndex: 0,
        eventIndex: 0,
        counterpartyAccountId: bob.id
      },
      {
        accountId: bob.id,
        denom: "uakt",
        delta: "-100",
        balanceAfter: "0",
        reason: "transfer",
        height: 10,
        txIndex: 0,
        eventIndex: 1,
        counterpartyAccountId: alice.id
      },
      { accountId: alice.id, denom: "uakt", delta: "5", balanceAfter: "105", reason: "reward", height: 20, txIndex: null, eventIndex: 0 },
      { accountId: alice.id, denom: "uact", delta: "300", balanceAfter: "300", reason: "bme", height: 20, txIndex: 0, eventIndex: 1 },
      { accountId: alice.id, denom: "uakt", delta: "-1", balanceAfter: "104", reason: "fee", height: 30, txIndex: 0, eventIndex: 0 },
      {
        accountId: alice.id,
        denom: "uakt",
        delta: "-25",
        balanceAfter: "79",
        reason: "transfer",
        height: 30,
        txIndex: 0,
        eventIndex: 2,
        counterpartyAccountId: bob.id
      },
      {
        accountId: bob.id,
        denom: "uakt",
        delta: "25",
        balanceAfter: "25",
        reason: "transfer",
        height: 30,
        txIndex: 0,
        eventIndex: 3,
        counterpartyAccountId: alice.id
      }
    ]);

    return { service: container.resolve(AddressBalanceLedgerService), db, aliceId: alice.id };
  }
});
