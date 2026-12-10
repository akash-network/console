import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TransactionQueryService } from "@src/services/transaction-query/transaction-query.service";

describe(TransactionQueryService.name, () => {
  it("lists the most recent transactions newest block first and in block order, with each message's amount", async () => {
    const { service } = await setup();

    const transactions = await service.listLatest(3);

    expect(transactions).toEqual([
      {
        height: 3,
        index: 0,
        datetime: "2026-08-11T00:00:12.000Z",
        hash: "CC".repeat(32),
        code: 0,
        codespace: null,
        error: null,
        gasUsed: 10,
        gasWanted: 20,
        fee: [],
        memo: null,
        messages: []
      },
      {
        height: 2,
        index: 0,
        datetime: "2026-08-11T00:00:06.000Z",
        hash: "AA".repeat(32),
        code: 0,
        codespace: null,
        error: null,
        gasUsed: 100,
        gasWanted: 200,
        fee: [{ denom: "uakt", amount: "5" }],
        memo: "hello",
        messages: [
          { index: 0, type: "/cosmos.bank.v1beta1.MsgSend", amount: { denom: "uakt", amount: "25" } },
          { index: 1, type: "/akash.escrow.v1.MsgAccountDeposit", amount: { denom: "uact", amount: "500" } }
        ]
      },
      {
        height: 2,
        index: 1,
        datetime: "2026-08-11T00:00:06.000Z",
        hash: "BB".repeat(32),
        code: 5,
        codespace: "sdk",
        error: "insufficient funds",
        gasUsed: 50,
        gasWanted: 60,
        fee: [],
        memo: null,
        messages: [{ index: 0, type: "/akash.escrow.v1.MsgAccountDeposit", amount: null }]
      }
    ]);
  });

  it("stops at the requested number of transactions and returns none from an empty chain", async () => {
    const { service, db } = await setup();

    expect((await service.listLatest(1)).map(transaction => transaction.height)).toEqual([3]);

    await db.delete(Messages);
    await db.delete(Transactions);

    expect(await service.listLatest(5)).toEqual([]);
  });

  it("returns a transaction by hash in either letter case with its signers and its messages in proto JSON", async () => {
    const { service } = await setup();

    const transaction = await service.getByHash("aa".repeat(32));

    expect(transaction).toEqual({
      height: 2,
      index: 0,
      datetime: "2026-08-11T00:00:06.000Z",
      hash: "AA".repeat(32),
      code: 0,
      codespace: null,
      error: null,
      gasUsed: 100,
      gasWanted: 200,
      fee: [{ denom: "uakt", amount: "5" }],
      memo: "hello",
      feePayer: "akash1payer",
      feeGranter: "akash1granter",
      signers: [{ address: "akash1multisig", sequence: "7", multisig: { threshold: 2, members: ["akash1a", "akash1b", "akash1c"] } }],
      messages: [
        {
          index: 0,
          type: "/cosmos.bank.v1beta1.MsgSend",
          amount: { denom: "uakt", amount: "25" },
          data: { from_address: "akash1from", to_address: "akash1to", amount: [{ denom: "uakt", amount: "25" }] },
          relatedDeployment: null
        },
        {
          index: 1,
          type: "/akash.escrow.v1.MsgAccountDeposit",
          amount: { denom: "uact", amount: "500" },
          data: { id: { scope: "deployment", xid: "akash1owner/42" }, signer: "akash1owner", deposit: { amount: { denom: "uact", amount: "500" }, sources: ["grant"] } },
          relatedDeployment: { owner: "akash1owner", dseq: "42" }
        }
      ]
    });
  });

  it("serves a failed deposit with its deployment and error but no amount, and a transaction without messages", async () => {
    const { service } = await setup();

    const failed = await service.getByHash("BB".repeat(32));
    const empty = await service.getByHash("CC".repeat(32));

    expect(failed?.messages).toEqual([expect.objectContaining({ amount: null, relatedDeployment: { owner: "akash1owner", dseq: "42" } })]);
    expect(empty?.messages).toEqual([]);
    expect(failed).toEqual(expect.objectContaining({ code: 5, error: "insufficient funds", signers: [], feePayer: null }));
  });

  it("returns null for a hash that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByHash("DD".repeat(32))).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);

    await db.insert(Blocks).values(
      [1, 2, 3].map(height => ({
        height,
        datetime: new Date(Date.parse("2026-08-11T00:00:00Z") + (height - 1) * 6000),
        hash: Buffer.from(`0${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 0
      }))
    );
    await db.insert(Transactions).values([
      {
        height: 2,
        index: 1,
        hash: Buffer.from("bb".repeat(32), "hex"),
        code: 5,
        codespace: "sdk",
        errorLog: "insufficient funds",
        gasUsed: 50,
        gasWanted: 60,
        fee: []
      },
      {
        height: 2,
        index: 0,
        hash: Buffer.from("aa".repeat(32), "hex"),
        code: 0,
        gasUsed: 100,
        gasWanted: 200,
        fee: [{ denom: "uakt", amount: "5" }],
        memo: "hello",
        feePayer: "akash1payer",
        feeGranter: "akash1granter",
        signers: [{ address: "akash1multisig", sequence: "7", multisig: { threshold: 2, members: ["akash1a", "akash1b", "akash1c"] } }]
      },
      { height: 3, index: 0, hash: Buffer.from("cc".repeat(32), "hex"), code: 0, gasUsed: 10, gasWanted: 20, fee: [] }
    ]);
    const [send, deposit] = await db
      .insert(MessageTypes)
      .values([{ type: "/cosmos.bank.v1beta1.MsgSend" }, { type: "/akash.escrow.v1.MsgAccountDeposit" }])
      .returning();
    const depositBody = { id: { xid: "akash1owner/42", scope: 1 }, signer: "akash1owner", deposit: { amount: { denom: "uact", amount: "500" }, sources: [2] } };
    await db.insert(Messages).values([
      { height: 2, txIndex: 0, index: 1, typeId: deposit.id, body: depositBody },
      { height: 2, txIndex: 0, index: 0, typeId: send.id, body: { amount: [{ denom: "uakt", amount: "25" }], toAddress: "akash1to", fromAddress: "akash1from" } },
      { height: 2, txIndex: 1, index: 0, typeId: deposit.id, body: depositBody },
      { height: 1, txIndex: 0, index: 0, typeId: send.id, body: { amount: [{ denom: "uakt", amount: "1" }] } }
    ]);

    const service = container.resolve(TransactionQueryService);
    return { service, db };
  }
});
