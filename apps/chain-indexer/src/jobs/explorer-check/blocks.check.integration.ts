import { toBase64, toHex } from "@cosmjs/encoding";
import { AuthInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { createHash } from "node:crypto";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, IndexerState, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { BlocksCheck } from "@src/jobs/explorer-check/blocks.check";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const HEIGHT = 200_000;
const TIME = new Date("2026-12-20T12:00:00.123Z");
const SEND = "/cosmos.bank.v1beta1.MsgSend";
const VOTE = "/cosmos.gov.v1.MsgVote";
const RAW_TX = TxRaw.encode(
  TxRaw.fromPartial({
    bodyBytes: TxBody.encode(TxBody.fromPartial({ messages: [{ typeUrl: SEND }, { typeUrl: VOTE }] })).finish(),
    authInfoBytes: AuthInfo.encode(AuthInfo.fromPartial({ fee: { amount: [{ denom: "uakt", amount: "5000" }] } })).finish()
  })
).finish();
const TX_HASH = createHash("sha256").update(RAW_TX).digest();

describe(BlocksCheck.name, () => {
  it("passes when a block and its transactions are stored as the chain has them", async () => {
    const { check, signal } = await setup({ heights: [HEIGHT] });

    expect(await check.run(signal)).toEqual({ status: "compared", height: HEIGHT, compared: 1, differences: [] });
  });

  it("takes the chain's missing result fields for a success without gas", async () => {
    const { check, signal } = await setup({ heights: [HEIGHT], transaction: { gasUsed: 0, gasWanted: 0 }, chainResult: {} });

    expect(await check.run(signal)).toMatchObject({ differences: [] });
  });

  it("takes an absurd gas limit for the amount it is stored as", async () => {
    const { check, signal } = await setup({
      heights: [HEIGHT],
      transaction: { gasWanted: Number.MAX_SAFE_INTEGER },
      chainResult: { gas_used: "90", gas_wanted: "18446744073709551615" }
    });

    expect(await check.run(signal)).toMatchObject({ differences: [] });
  });

  it("finds what differs in a block and in its transactions", async () => {
    const { check, signal } = await setup({
      heights: [HEIGHT],
      block: { hash: Buffer.from("bb", "hex"), datetime: new Date(TIME.getTime() + 1), proposerAddress: "BB" },
      transaction: { hash: Buffer.from("cc", "hex"), code: 5, gasUsed: 91, fee: [] },
      messageTypes: [VOTE, SEND]
    });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: `block ${HEIGHT}`, field: "hash", chain: "AA", index: "BB" },
        { subject: `block ${HEIGHT}`, field: "time", chain: "2026-12-20T12:00:00.123Z", index: "2026-12-20T12:00:00.124Z" },
        { subject: `block ${HEIGHT}`, field: "proposer", chain: "AA", index: "BB" },
        { subject: `block ${HEIGHT}`, field: "transaction 0 hash", chain: toHex(TX_HASH).toUpperCase(), index: "CC" },
        { subject: `block ${HEIGHT}`, field: "transaction 0 result", chain: "code 0, 90 of 100 gas", index: "code 5, 91 of 100 gas" },
        { subject: `block ${HEIGHT}`, field: "transaction 0 fee", chain: "5000uakt", index: "" },
        { subject: `block ${HEIGHT}`, field: "transaction 0 messages", chain: `${SEND},${VOTE}`, index: `${VOTE},${SEND}` }
      ]
    });
  });

  it("finds a block the index misses", async () => {
    const { check, signal } = await setup({ heights: [HEIGHT - 1], checkpoint: HEIGHT });

    const outcome = await check.run(signal);

    expect(outcome).toMatchObject({
      compared: 2,
      differences: expect.arrayContaining([{ subject: `block ${HEIGHT}`, field: "hash", chain: "AA", index: null }])
    });
  });

  it("picks from about the last week and from no block before the first one indexed", async () => {
    const { check, rpc, signal } = await setup({ heights: [1, HEIGHT] });

    await check.run(signal);

    const heights = rpc.getBlock.mock.calls.map(([height]) => height);
    expect(heights.length).toBeGreaterThan(40);
    expect(new Set(heights).size).toBe(heights.length);
    expect(Math.min(...heights)).toBeGreaterThan(HEIGHT - 100_000);
    expect(Math.max(...heights)).toBeLessThanOrEqual(HEIGHT);
  });

  it("waits for the index to reach a first height", async () => {
    const { check, db, signal } = await setup({ heights: [HEIGHT] });
    await db.delete(IndexerState);

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "no-checkpoint" });
  });

  async function setup(input: {
    heights: number[];
    checkpoint?: number;
    block?: Partial<typeof Blocks.$inferInsert>;
    transaction?: Partial<typeof Transactions.$inferInsert>;
    messageTypes?: string[];
    chainResult?: { gas_used?: string; gas_wanted?: string };
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: input.checkpoint ?? HEIGHT, updatedAt: new Date() });
    const types = await db
      .insert(MessageTypes)
      .values([{ type: SEND }, { type: VOTE }])
      .returning();
    for (const height of input.heights) {
      await db.insert(Blocks).values({ height, datetime: TIME, hash: Buffer.from("aa", "hex"), proposerAddress: "AA", txCount: 1, ...input.block });
      await db
        .insert(Transactions)
        .values({ height, index: 0, hash: TX_HASH, code: 0, gasUsed: 90, gasWanted: 100, fee: [{ denom: "uakt", amount: "5000" }], ...input.transaction });
      await db.insert(Messages).values(
        (input.messageTypes ?? [SEND, VOTE]).map((messageType, index) => ({
          height,
          txIndex: 0,
          index,
          typeId: types.find(({ type }) => type === messageType)!.id
        }))
      );
    }

    const rpc = mock<RpcClientPool>();
    rpc.getBlock.mockImplementation(async height => ({
      block_id: { hash: "AA" },
      block: { header: { height: String(height), time: "2026-12-20T12:00:00.123456789Z", proposer_address: "AA" }, data: { txs: [toBase64(RAW_TX)] } }
    }));
    rpc.getBlockResults.mockImplementation(async height => ({
      height: String(height),
      txs_results: [input.chainResult ?? { code: 0, gas_used: "90", gas_wanted: "100" }]
    }));

    return { check: new BlocksCheck(db, new ChainStateReader(rpc, mock<LoggerService>()), rpc), db, rpc, signal: new AbortController().signal };
  }
});
