import { toBech32 } from "@cosmjs/encoding";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Proposals, Transactions, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { MAX_SEARCH_RESULTS, SearchService } from "@src/services/search/search.service";

const KEY_BYTES = Uint8Array.from({ length: 20 }, (_, index) => index + 1);
const ACCOUNT = toBech32("akash", KEY_BYTES);
const OPERATOR = toBech32("akashvaloper", KEY_BYTES);
const CONSENSUS_HEX = "0102030405060708090A0B0C0D0E0F1011121314";

describe(SearchService.name, () => {
  it("finds the block and the proposal a number names", async () => {
    const { service } = await setup();

    expect(await service.search("7")).toEqual([
      { type: "block", height: 7 },
      { type: "proposal", id: 7, title: "Upgrade" }
    ]);
    expect(await service.search("8")).toEqual([{ type: "block", height: 8 }]);
    expect(await service.search("9")).toEqual([]);
  });

  it("finds a transaction by hash in either letter case", async () => {
    const { service } = await setup();

    expect(await service.search("ab".repeat(32))).toEqual([{ type: "transaction", hash: "AB".repeat(32), height: 7 }]);
    expect(await service.search("CD".repeat(32))).toEqual([]);
  });

  it("finds a block by hash in either letter case", async () => {
    const { service } = await setup();

    expect(await service.search("ef".repeat(32))).toEqual([{ type: "block", height: 8 }]);
    expect(await service.search("EF".repeat(32))).toEqual([{ type: "block", height: 8 }]);
  });

  it("finds both a transaction and a block that share a hash", async () => {
    const { service, db } = await setup();
    await db
      .insert(Blocks)
      .values({ height: 9, datetime: new Date("2026-12-01T00:00:00Z"), hash: Buffer.from("ab".repeat(32), "hex"), proposerAddress: CONSENSUS_HEX, txCount: 0 });

    expect(await service.search("AB".repeat(32))).toEqual([
      { type: "transaction", hash: "AB".repeat(32), height: 7 },
      { type: "block", height: 9 }
    ]);
  });

  it("finds an account and the validator it operates by the account address", async () => {
    const { service } = await setup();

    expect(await service.search(ACCOUNT)).toEqual([
      { type: "account", address: ACCOUNT },
      { type: "validator", operatorAddress: OPERATOR, moniker: "Alpha" }
    ]);
    expect(await service.search(toBech32("akash", new Uint8Array(20)))).toEqual([]);
  });

  it("finds a validator by operator address and by consensus address in bech32 or hex", async () => {
    const { service } = await setup();
    const validator = { type: "validator", operatorAddress: OPERATOR, moniker: "Alpha" };

    expect(await service.search(OPERATOR)).toEqual([validator]);
    expect(await service.search(toBech32("akashvalcons", KEY_BYTES))).toEqual([validator]);
    expect(await service.search(CONSENSUS_HEX.toLowerCase())).toEqual([validator]);
  });

  it("finds validators by the start of their moniker, in any letter case, most staked first", async () => {
    const { service } = await setup();

    expect(await service.search("al")).toEqual([
      { type: "validator", operatorAddress: "akashvaloper1beta", moniker: "ALPHA two" },
      { type: "validator", operatorAddress: OPERATOR, moniker: "Alpha" },
      { type: "validator", operatorAddress: "akashvaloper1gamma", moniker: "alpha_3%" }
    ]);
    expect(await service.search("pha")).toEqual([]);
  });

  it("matches the wildcard characters of a moniker literally", async () => {
    const { service } = await setup();

    expect(await service.search("alpha_3%")).toEqual([{ type: "validator", operatorAddress: "akashvaloper1gamma", moniker: "alpha_3%" }]);
    expect(await service.search("alpha_")).toEqual([{ type: "validator", operatorAddress: "akashvaloper1gamma", moniker: "alpha_3%" }]);
    expect(await service.search("%")).toEqual([]);
    expect(await service.search("\\")).toEqual([]);
  });

  it("returns at most ten validators for a broad moniker prefix", async () => {
    const { service, db } = await setup();
    await db
      .insert(Validators)
      .values(
        Array.from({ length: MAX_SEARCH_RESULTS + 2 }, (_, index) => ({ operatorAddress: `akashvaloper1many${index}`, moniker: `many ${index}`, tokens: "1" }))
      );

    expect(await service.search("many")).toHaveLength(MAX_SEARCH_RESULTS);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Transactions);
    await db.delete(Proposals);
    await db.delete(Blocks);
    await db.delete(Validators);
    await db.delete(Accounts);

    await db.insert(Blocks).values(
      [
        { height: 7, hash: "01" },
        { height: 8, hash: "ef".repeat(32) }
      ].map(({ height, hash }) => ({
        height,
        datetime: new Date("2026-12-01T00:00:00Z"),
        hash: Buffer.from(hash, "hex"),
        proposerAddress: CONSENSUS_HEX,
        txCount: 0
      }))
    );
    await db.insert(Transactions).values({ height: 7, index: 0, hash: Buffer.from("ab".repeat(32), "hex"), code: 0, gasUsed: 1, gasWanted: 1, fee: [] });
    await db.insert(Proposals).values({ id: 7, title: "Upgrade", status: "passed", submitHeight: 7 });
    await db.insert(Accounts).values({ address: ACCOUNT });
    await db.insert(Validators).values([
      { operatorAddress: OPERATOR, accountAddress: ACCOUNT, hexAddress: CONSENSUS_HEX, moniker: "Alpha", tokens: "500" },
      { operatorAddress: "akashvaloper1beta", moniker: "ALPHA two", tokens: "900" },
      { operatorAddress: "akashvaloper1gamma", moniker: "alpha_3%", tokens: null },
      { operatorAddress: "akashvaloper1delta", moniker: "Omega", tokens: "1000" }
    ]);

    return { service: new SearchService(db), db };
  }
});
