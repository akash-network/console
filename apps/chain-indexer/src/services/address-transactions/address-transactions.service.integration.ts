import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, AccountTxs, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { roleBit } from "@src/pipeline/balance/account-tx-roles";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressTransactionsService } from "@src/services/address-transactions/address-transactions.service";

const ALICE = "akash1alice000000000000000000000000000000000";
const BOB = "akash1bob00000000000000000000000000000000000";

describe(AddressTransactionsService.name, () => {
  it("lists an address's transactions newest first with every role it played, one entry per transaction", async () => {
    const { service } = await setup();

    const page = await service.list(ALICE, { skip: 0, limit: 10 });

    expect(page.hasMore).toBe(false);
    expect(page.transactions).toEqual([
      {
        height: 3,
        datetime: "2026-08-11T00:00:12.000Z",
        hash: "CC00",
        code: 0,
        error: null,
        gasUsed: 10,
        gasWanted: 20,
        fee: [],
        memo: "thanks",
        roles: ["receiver"],
        messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "40" } }]
      },
      expect.objectContaining({ height: 2, hash: "BB01", code: 11, error: "out of gas", memo: null, roles: ["sender", "signer"], messages: [] }),
      expect.objectContaining({
        height: 2,
        hash: "BB00",
        roles: ["signer"],
        messages: [{ index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: null }]
      })
    ]);
  });

  it("pages with skip and limit and says whether older transactions follow", async () => {
    const { service } = await setup();

    const middle = await service.list(ALICE, { skip: 1, limit: 1 });
    const last = await service.list(ALICE, { skip: 2, limit: 1 });

    expect(middle).toMatchObject({ hasMore: true, nextCursor: "2-1", transactions: [expect.objectContaining({ hash: "BB01" })] });
    expect(last).toMatchObject({ hasMore: false, nextCursor: null, transactions: [expect.objectContaining({ hash: "BB00" })] });
  });

  it("walks the whole history page by page through the cursor of each page", async () => {
    const { service } = await setup();

    const first = await service.list(ALICE, { skip: 0, limit: 1 });
    const second = await service.list(ALICE, { skip: 0, limit: 1, before: first.nextCursor! });
    const third = await service.list(ALICE, { skip: 0, limit: 1, before: second.nextCursor! });

    expect(first).toMatchObject({ hasMore: true, nextCursor: "3-0", transactions: [expect.objectContaining({ hash: "CC00" })] });
    expect(second).toMatchObject({ hasMore: true, nextCursor: "2-1", transactions: [expect.objectContaining({ hash: "BB01" })] });
    expect(third).toMatchObject({ hasMore: false, nextCursor: null, transactions: [expect.objectContaining({ hash: "BB00" })] });
  });

  it("reads the transactions strictly older than the cursor, skipping from there", async () => {
    const { service } = await setup();

    const page = await service.list(ALICE, { skip: 1, limit: 5, before: "3-0" });

    expect(page).toMatchObject({ hasMore: false, nextCursor: null, transactions: [expect.objectContaining({ hash: "BB00" })] });
  });

  it("orders the transactions of one block by index when the cursor falls inside it", async () => {
    const { service } = await setup();

    const page = await service.list(ALICE, { skip: 0, limit: 5, before: "2-1" });

    expect(page.transactions.map(transaction => transaction.hash)).toEqual(["BB00"]);
  });

  it("returns an empty last page below the oldest transaction", async () => {
    const { service } = await setup();

    expect(await service.list(ALICE, { skip: 0, limit: 5, before: "2-0" })).toEqual({ hasMore: false, nextCursor: null, transactions: [] });
  });

  it("returns an empty page for an address the chain never touched", async () => {
    const { service } = await setup();

    expect(await service.list("akash1nobody0000000000000000000000000000000", { skip: 0, limit: 10 })).toEqual({
      hasMore: false,
      nextCursor: null,
      transactions: []
    });
  });

  it("finds the block an address first appears in, whatever part it played there", async () => {
    const { service } = await setup();

    expect(await service.findFirstHeight(ALICE)).toBe(2);
    expect(await service.findFirstHeight(BOB)).toBe(3);
  });

  it("finds no first block for an address the chain never touched", async () => {
    const { service } = await setup();

    expect(await service.findFirstHeight("akash1nobody0000000000000000000000000000000")).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(AccountTxs);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Accounts);

    const [alice, bob] = await db
      .insert(Accounts)
      .values([{ address: ALICE }, { address: BOB }])
      .returning();
    await db.insert(Blocks).values([
      { height: 2, datetime: new Date("2026-08-11T00:00:06Z"), hash: Buffer.from("aa02", "hex"), parentHash: null, proposerAddress: "P", txCount: 2 },
      { height: 3, datetime: new Date("2026-08-11T00:00:12Z"), hash: Buffer.from("aa03", "hex"), parentHash: null, proposerAddress: "P", txCount: 1 }
    ]);
    await db.insert(Transactions).values([
      { height: 2, index: 0, hash: Buffer.from("bb00", "hex"), code: 0, gasUsed: 1, gasWanted: 2, fee: [] },
      { height: 2, index: 1, hash: Buffer.from("bb01", "hex"), code: 11, errorLog: "out of gas", gasUsed: 1, gasWanted: 2, fee: [] },
      { height: 3, index: 0, hash: Buffer.from("cc00", "hex"), code: 0, gasUsed: 10, gasWanted: 20, fee: [], memo: "thanks" }
    ]);
    const [send] = await db.insert(MessageTypes).values({ type: "/cosmos.bank.v1beta1.MsgSend" }).returning();
    await db.insert(Messages).values([
      { height: 2, txIndex: 0, index: 0, typeId: send.id, body: null },
      { height: 3, txIndex: 0, index: 0, typeId: send.id, body: { amount: [{ denom: "uakt", amount: "40" }] } }
    ]);
    await db.insert(AccountTxs).values([
      { accountId: alice.id, height: 2, txIndex: 0, roles: roleBit("signer") },
      { accountId: alice.id, height: 2, txIndex: 1, roles: roleBit("signer") | roleBit("sender") },
      { accountId: alice.id, height: 3, txIndex: 0, roles: roleBit("receiver") },
      { accountId: bob.id, height: 3, txIndex: 0, roles: roleBit("signer") }
    ]);

    const service = container.resolve(AddressTransactionsService);
    return { service, db };
  }
});
