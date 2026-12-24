import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, vi } from "vitest";

import { Accounts, AccountTxs, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { ADDRESS_MESSAGES_SCAN_BUDGET, AddressMessagesService } from "@src/services/address-messages/address-messages.service";

const SEND = "/cosmos.bank.v1beta1.MsgSend";
const DELEGATE = "/cosmos.staking.v1beta1.MsgDelegate";
const ALICE = "akash1alice";
const BOB = "akash1bob";
const CAROL = "akash1carol";

describe(AddressMessagesService.name, () => {
  it("lists the messages of the address's transactions newest first, failed ones included", async () => {
    const { service } = await setup();

    const page = await service.list(ALICE, { limit: 20 });

    expect(page.nextCursor).toBeNull();
    expect(page.messages.map(keyOf)).toEqual(["3-0-0", "2-0-2", "2-0-1", "2-0-0", "1-0-0"]);
    expect(page.messages[0]).toEqual({
      height: 3,
      datetime: "2026-12-01T00:00:18.000Z",
      txIndex: 0,
      txHash: "30".repeat(32),
      code: 5,
      index: 0,
      type: DELEGATE,
      data: { delegator_address: ALICE, validator_address: "akashvaloper1v", amount: { denom: "uakt", amount: "9" } }
    });
    expect(page.messages[4]).toMatchObject({ type: SEND, code: 0, data: { from_address: ALICE, to_address: BOB, amount: [{ denom: "uakt", amount: "1" }] } });
  });

  it("pages through the messages with the cursor of each page, within a transaction too", async () => {
    const { service } = await setup();

    const first = await service.list(ALICE, { limit: 2 });
    const second = await service.list(ALICE, { limit: 2, before: first.nextCursor! });
    const third = await service.list(ALICE, { limit: 2, before: second.nextCursor! });

    expect([first, second, third].map(page => page.messages.map(keyOf))).toEqual([["3-0-0", "2-0-2"], ["2-0-1", "2-0-0"], ["1-0-0"]]);
    expect([first.nextCursor, second.nextCursor, third.nextCursor]).toEqual(["2-0-2", "2-0-0", null]);
  });

  it("lists only the messages of one type", async () => {
    const { service } = await setup();

    const page = await service.list(ALICE, { type: SEND, limit: 20 });

    expect(page.messages.map(keyOf)).toEqual(["2-0-2", "2-0-0", "1-0-0"]);
    expect(page.messages.every(message => message.type === SEND)).toBe(true);
  });

  it("does not list messages of transactions the address took no part in", async () => {
    const { service } = await setup();

    expect((await service.list(BOB, { limit: 20 })).messages.map(keyOf)).toEqual(["2-1-0"]);
  });

  it("returns an empty last page for an unknown address or message type", async () => {
    const { service } = await setup();

    expect(await service.list("akash1nobody", { limit: 20 })).toEqual({ messages: [], nextCursor: null });
    expect(await service.list(ALICE, { type: "/cosmos.gov.v1.MsgVote", limit: 20 })).toEqual({ messages: [], nextCursor: null });
  });

  it("stops a page at its scan budget and resumes below the last transaction it read", async () => {
    const { service, db } = await setup();
    const [carol] = await db.insert(Accounts).values({ address: CAROL }).returning();
    await db.insert(AccountTxs).values({ accountId: carol.id, height: 1, txIndex: 0, roles: 1 });
    const firstEmptyHeight = 10;
    await db.execute(
      sql`INSERT INTO ${AccountTxs} (account_id, height, tx_index, roles) SELECT ${carol.id}, h, 0, 1 FROM generate_series(${firstEmptyHeight}::bigint, ${firstEmptyHeight + ADDRESS_MESSAGES_SCAN_BUDGET - 1}::bigint) AS h`
    );

    const first = await service.list(CAROL, { limit: 20 });
    const second = await service.list(CAROL, { limit: 20, before: first.nextCursor! });

    expect(first).toEqual({ messages: [], nextCursor: `${firstEmptyHeight}-0-0` });
    expect(second.messages.map(keyOf)).toEqual(["1-0-0"]);
    expect(second.nextCursor).toBeNull();
  });

  it("reads a page and the boundary its cursor resumes from in one read-only repeatable-read snapshot", async () => {
    const { service, db } = await setup();
    const transaction = vi.spyOn(db, "transaction");

    await service.list(ALICE, { limit: 20 });

    expect(transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "repeatable read", accessMode: "read only" });
    transaction.mockRestore();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(AccountTxs);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Accounts);

    await db.insert(Blocks).values(
      [1, 2, 3].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-12-01T00:00:00Z") + height * 6000),
        hash: Buffer.from(`0${height}`, "hex"),
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    await db.insert(Transactions).values(
      [
        [1, 0, 0],
        [2, 0, 0],
        [2, 1, 0],
        [3, 0, 5]
      ].map(([height, index, code]) => ({
        height,
        index,
        code,
        hash: Buffer.from(`${height}${index}`.padStart(2, "0").repeat(32), "hex"),
        gasUsed: 1,
        gasWanted: 1,
        fee: []
      }))
    );
    const [send, delegate] = await db.insert(MessageTypes).values([{ type: SEND }, { type: DELEGATE }]).returning();
    const sendBody = { fromAddress: ALICE, toAddress: BOB, amount: [{ denom: "uakt", amount: "1" }] };
    const delegateBody = { delegatorAddress: ALICE, validatorAddress: "akashvaloper1v", amount: { denom: "uakt", amount: "9" } };
    await db.insert(Messages).values([
      { height: 1, txIndex: 0, index: 0, typeId: send.id, body: sendBody },
      { height: 2, txIndex: 0, index: 0, typeId: send.id, body: sendBody },
      { height: 2, txIndex: 0, index: 1, typeId: delegate.id, body: delegateBody },
      { height: 2, txIndex: 0, index: 2, typeId: send.id, body: sendBody },
      { height: 2, txIndex: 1, index: 0, typeId: send.id, body: { fromAddress: BOB, toAddress: "akash1other", amount: [] } },
      { height: 3, txIndex: 0, index: 0, typeId: delegate.id, body: delegateBody }
    ]);
    const [alice, bob] = await db.insert(Accounts).values([{ address: ALICE }, { address: BOB }]).returning();
    await db.insert(AccountTxs).values([
      { accountId: alice.id, height: 1, txIndex: 0, roles: 1 },
      { accountId: alice.id, height: 2, txIndex: 0, roles: 1 },
      { accountId: alice.id, height: 3, txIndex: 0, roles: 1 },
      { accountId: bob.id, height: 2, txIndex: 1, roles: 1 }
    ]);

    return { service: new AddressMessagesService(db, container.resolve(TYPE_REGISTRY)), db };
  }
});

function keyOf(message: { height: number; txIndex: number; index: number }): string {
  return `${message.height}-${message.txIndex}-${message.index}`;
}
