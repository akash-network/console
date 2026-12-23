import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ListTransactionsQuery } from "@src/http-schemas/transactions.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TransactionKeysService } from "@src/services/transaction-query/transaction-keys.service";

const SEND = "/cosmos.bank.v1beta1.MsgSend";
const OLD_BID = "/akash.market.v1beta4.MsgCreateBid";
const NEW_BID = "/akash.market.v1beta5.MsgCreateBid";
const OTHER_BID_LIKE = "/akash.market.v1beta5.MsgRecreateBid";

const TRANSACTIONS = [
  { key: "4-0", code: 0, types: [NEW_BID] },
  { key: "4-1", code: 5, types: [SEND] },
  { key: "4-2", code: 0, types: [SEND, NEW_BID, SEND] },
  { key: "3-0", code: 0, types: [OTHER_BID_LIKE] },
  { key: "2-0", code: 5, types: [OLD_BID] },
  { key: "2-1", code: 0, types: [SEND] },
  { key: "1-0", code: 0, types: [OLD_BID, OLD_BID] },
  { key: "1-1", code: 0, types: [] }
];
const ALL_KEYS = TRANSACTIONS.map(({ key }) => key);

describe(TransactionKeysService.name, () => {
  it("pages through every transaction, newest block first and in block order within one", async () => {
    const { listPages } = await setup();

    expect(await listPages({ limit: 3 })).toEqual([ALL_KEYS.slice(0, 3), ALL_KEYS.slice(3, 6), ALL_KEYS.slice(6)]);
    expect(await listPages({ limit: 2 })).toHaveLength(4);
    expect(await listPages({ limit: 8 })).toEqual([ALL_KEYS]);
  });

  it.each([
    ["failed" as const, ["4-1", "2-0"]],
    ["success" as const, ["4-0", "4-2", "3-0", "2-1", "1-0", "1-1"]]
  ])("lists only the transactions with the result %s", async (result, keys) => {
    const { listPages } = await setup();

    expect((await listPages({ limit: 1, result })).flat()).toEqual(keys);
  });

  it("finds a message name in every version of it and lists each transaction once", async () => {
    const { listPages } = await setup();

    expect((await listPages({ limit: 1, type: "MsgCreateBid" })).flat()).toEqual(["4-0", "4-2", "2-0", "1-0"]);
    expect(await listPages({ limit: 4, type: "MsgCreateBid" })).toEqual([["4-0", "4-2", "2-0", "1-0"]]);
  });

  it("finds a type URL in that version alone", async () => {
    const { listPages } = await setup();

    expect(await listPages({ limit: 5, type: OLD_BID })).toEqual([["2-0", "1-0"]]);
  });

  it("merges several types in chain order", async () => {
    const { listPages } = await setup();

    expect(await listPages({ limit: 2, type: `MsgSend,${OLD_BID}` })).toEqual([["4-1", "4-2"], ["2-0", "2-1"], ["1-0"]]);
  });

  it("lists nothing for a type the chain never had", async () => {
    const { listPages } = await setup();

    expect(await listPages({ limit: 5, type: "MsgUnknown" })).toEqual([[]]);
    expect(await listPages({ limit: 5, type: "CreateBid" })).toEqual([[]]);
  });

  it("combines a type with a result", async () => {
    const { listPages } = await setup();

    expect(await listPages({ limit: 5, type: "MsgCreateBid", result: "failed" })).toEqual([["2-0"]]);
    expect(await listPages({ limit: 1, type: "MsgCreateBid", result: "success" })).toEqual([["4-0"], ["4-2"], ["1-0"]]);
  });

  it("stops looking at the scan budget and continues below the last transaction it looked at", async () => {
    const { service, listPages } = await setup();
    const query = { limit: 5, type: "MsgCreateBid", result: "failed" } as const;

    expect(await service.find(query, 2)).toEqual({ keys: [], nextCursor: "4-2" });
    expect(await listPages(query, 2)).toEqual([[], ["2-0"], []]);
    expect(await listPages(query, 3)).toEqual([["2-0"], []]);
  });

  it("looks less far when the filter names several types, and still finds every match over the pages", async () => {
    const { service, listPages } = await setup();
    const query = { limit: 5, type: "MsgCreateBid", result: "failed" } as const;

    expect(await service.find(query, 100, 4)).toEqual(await service.find(query, 2));
    expect((await listPages(query, 100, 4)).flat()).toEqual(["2-0"]);
    expect(await service.find(query, 100, 200)).toEqual({ keys: [{ height: 2, index: 0 }], nextCursor: null });
  });

  it("starts at the window's first block and ends before its last", async () => {
    const { listPages } = await setup();
    const window = { from: "2026-08-11T00:00:02.000Z", to: "2026-08-11T00:00:04.000Z" };

    expect((await listPages({ limit: 2, ...window })).flat()).toEqual(["3-0", "2-0", "2-1"]);
    expect((await listPages({ limit: 5, type: "MsgCreateBid", ...window })).flat()).toEqual(["2-0"]);
    expect((await listPages({ limit: 5, from: "2026-08-11T00:00:04.000Z" })).flat()).toEqual(["4-0", "4-1", "4-2"]);
    expect((await listPages({ limit: 5, to: "2026-08-11T00:00:02.000Z" })).flat()).toEqual(["1-0", "1-1"]);
  });

  it("treats a window past the newest block as open and one that starts there as empty", async () => {
    const { listPages } = await setup();

    expect((await listPages({ limit: 100, to: "2030-01-01T00:00:00.000Z" })).flat()).toEqual(ALL_KEYS);
    expect((await listPages({ limit: 100, from: "2030-01-01T00:00:00.000Z" })).flat()).toEqual([]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);

    await db.insert(Blocks).values(
      [1, 2, 3, 4].map(height => ({
        height,
        datetime: new Date(Date.UTC(2026, 7, 11, 0, 0, height)),
        hash: Buffer.from([height]),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 0
      }))
    );
    const types = await db
      .insert(MessageTypes)
      .values([SEND, OLD_BID, NEW_BID, OTHER_BID_LIKE].map(type => ({ type })))
      .returning();
    const rows = TRANSACTIONS.map(({ key, ...rest }, position) => {
      const [height, index] = key.split("-").map(Number);
      return { height, index, position, ...rest };
    });
    await db
      .insert(Transactions)
      .values(rows.map(({ height, index, position, code }) => ({ height, index, hash: Buffer.from([position]), code, gasUsed: 1, gasWanted: 1, fee: [] })));
    await db
      .insert(Messages)
      .values(
        rows.flatMap(({ height, index: txIndex, types: names }) =>
          names.map((name, index) => ({ height, txIndex, index, typeId: types.find(({ type }) => type === name)!.id, body: null }))
        )
      );

    const service = container.resolve(TransactionKeysService);

    async function listPages(query: ListTransactionsQuery, scanBudget?: number, maxScannedMessages?: number) {
      const pages: string[][] = [];
      let before: string | null | undefined;
      do {
        const page = await service.find({ ...query, before: before ?? undefined }, scanBudget, maxScannedMessages);
        pages.push(page.keys.map(({ height, index }) => `${height}-${index}`));
        before = page.nextCursor;
      } while (before);
      return pages;
    }

    return { service, listPages };
  }
});
