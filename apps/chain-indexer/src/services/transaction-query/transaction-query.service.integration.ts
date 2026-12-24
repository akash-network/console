import { MsgVote } from "cosmjs-types/cosmos/gov/v1beta1/tx";
import { MsgExecuteContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { BlockEvents, Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { encodeEventLog } from "@src/events/event-log-codec";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import type { RawMessage } from "@src/services/transaction-mapping/raw-message-proto-json";
import type { RawTransactionMessagesService } from "@src/services/transaction-query/raw-transaction-messages.service";
import { TransactionKeysService } from "@src/services/transaction-query/transaction-keys.service";
import { TransactionQueryService } from "@src/services/transaction-query/transaction-query.service";

const CONTRACT_CALL_TYPE = "/cosmwasm.wasm.v1.MsgExecuteContract";
const SEND_EVENT = {
  index: 3,
  type: "transfer",
  msgIndex: 0,
  attributes: [
    ["recipient", "akash1to"],
    ["amount", "25uakt"]
  ] as [string, string][]
};
const FAILED_EVENT = { index: 0, type: "tx", msgIndex: null, attributes: [["fee", ""]] as [string, string][] };

describe(TransactionQueryService.name, () => {
  it("lists the most recent transactions newest block first and in block order, with each message's amount", async () => {
    const { service } = await setup();

    const page = await service.list({ limit: 3 });

    expect(page.nextCursor).toBe("2-1");
    expect(page.data).toEqual([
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

    expect((await service.list({ limit: 1 })).data.map(transaction => transaction.height)).toEqual([3]);

    await db.delete(Messages);
    await db.delete(Transactions);

    expect(await service.list({ limit: 5 })).toEqual({ data: [], nextCursor: null });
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
      timeoutHeight: "18446744073709551615",
      signers: [{ address: "akash1multisig", sequence: "7", multisig: { threshold: 2, members: ["akash1a", "akash1b", "akash1c"] } }],
      events: [SEND_EVENT],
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
          data: {
            id: { scope: "deployment", xid: "akash1owner/42" },
            signer: "akash1owner",
            deposit: { amount: { denom: "uact", amount: "500" }, sources: ["grant"] }
          },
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
    expect(failed).toEqual(expect.objectContaining({ code: 5, error: "insufficient funds", signers: [], feePayer: null, timeoutHeight: null }));
    expect(failed?.events).toEqual([FAILED_EVENT]);
  });

  it("decodes a body the indexer did not store from the chain's own bytes, and leaves stored bodies alone", async () => {
    const contractCall = MsgExecuteContract.encode(
      MsgExecuteContract.fromPartial({ sender: "akash1feeder", contract: "akash1oracle", msg: Buffer.from("{}") })
    ).finish();
    const { service, rawMessages } = await setup({
      rawMessages: [
        { typeUrl: CONTRACT_CALL_TYPE, value: contractCall },
        { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: new Uint8Array() }
      ]
    });

    const transaction = await service.getByHash("EE".repeat(32));

    expect(rawMessages.read).toHaveBeenCalledWith(1, 0);
    expect(transaction?.messages).toEqual([
      {
        index: 0,
        type: CONTRACT_CALL_TYPE,
        amount: null,
        data: { sender: "akash1feeder", contract: "akash1oracle", msg: "e30=", funds: [] },
        relatedDeployment: null
      },
      expect.objectContaining({
        index: 1,
        type: "/cosmos.bank.v1beta1.MsgSend",
        data: { amount: [{ denom: "uakt", amount: "1" }] }
      })
    ]);
  });

  it("serves an unstored body as null when the chain no longer serves the block or holds another message there", async () => {
    const unavailable = await setup({ rawMessages: null });
    const shifted = await setup({ rawMessages: [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: new Uint8Array() }] });

    expect((await unavailable.service.getByHash("EE".repeat(32)))?.messages[0]).toMatchObject({ type: CONTRACT_CALL_TYPE, data: null });
    expect((await shifted.service.getByHash("EE".repeat(32)))?.messages[0]).toMatchObject({ type: CONTRACT_CALL_TYPE, data: null });
  });

  it("does not read the chain for a transaction whose bodies are all stored", async () => {
    const { service, rawMessages } = await setup();

    await service.getByHash("aa".repeat(32));

    expect(rawMessages.read).not.toHaveBeenCalled();
  });

  it("serves no events for a transaction without any, or in a block the events module has not indexed", async () => {
    const { service } = await setup();

    expect((await service.getByHash("CC".repeat(32)))?.events).toEqual([]);
    expect((await service.getByHash("EE".repeat(32)))?.events).toEqual([]);
  });

  it("adds what the messages of an authorized execution say next to their bytes", async () => {
    const { service, db } = await setup();
    const vote = Buffer.from(MsgVote.encode(MsgVote.fromPartial({ proposalId: 42n, voter: "akash1voter", option: 1 })).finish()).toString("base64");
    const [exec] = await db.insert(MessageTypes).values({ type: "/cosmos.authz.v1beta1.MsgExec" }).returning();
    await db.insert(Messages).values({
      height: 3,
      txIndex: 0,
      index: 0,
      typeId: exec.id,
      body: { grantee: "akash1grantee", msgs: [{ typeUrl: "/cosmos.gov.v1beta1.MsgVote", value: vote, decoded: { voter: "akash1voter" } }] }
    });

    const transaction = await service.getByHash("CC".repeat(32));

    expect(transaction?.messages[0].data).toEqual({
      grantee: "akash1grantee",
      msgs: [{ type_url: "/cosmos.gov.v1beta1.MsgVote", value: vote, decoded: { proposal_id: "42", voter: "akash1voter", option: "VOTE_OPTION_YES" } }]
    });
  });

  it("returns null for a hash that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByHash("DD".repeat(32))).toBeNull();
  });

  async function setup(input: { rawMessages?: RawMessage[] | null } = {}) {
    const rawMessages = mock<RawTransactionMessagesService>();
    rawMessages.read.mockResolvedValue(input.rawMessages ?? null);
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(BlockEvents);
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
        timeoutHeight: "18446744073709551615",
        signers: [{ address: "akash1multisig", sequence: "7", multisig: { threshold: 2, members: ["akash1a", "akash1b", "akash1c"] } }]
      },
      { height: 3, index: 0, hash: Buffer.from("cc".repeat(32), "hex"), code: 0, gasUsed: 10, gasWanted: 20, fee: [] },
      { height: 1, index: 0, hash: Buffer.from("ee".repeat(32), "hex"), code: 0, gasUsed: 10, gasWanted: 20, fee: [] }
    ]);
    await db.insert(BlockEvents).values([
      {
        height: 2,
        typeIds: [],
        events: encodeEventLog({
          block: [],
          transactions: [
            { index: 1, events: [FAILED_EVENT] },
            { index: 0, events: [SEND_EVENT] }
          ]
        })
      },
      { height: 3, typeIds: [], events: encodeEventLog({ block: [{ index: 0, type: "active_validator", msgIndex: null, attributes: [] }], transactions: [] }) }
    ]);
    const [send, deposit, contractCall] = await db
      .insert(MessageTypes)
      .values([{ type: "/cosmos.bank.v1beta1.MsgSend" }, { type: "/akash.escrow.v1.MsgAccountDeposit" }, { type: CONTRACT_CALL_TYPE }])
      .returning();
    const depositBody = { id: { xid: "akash1owner/42", scope: 1 }, signer: "akash1owner", deposit: { amount: { denom: "uact", amount: "500" }, sources: [2] } };
    await db.insert(Messages).values([
      { height: 2, txIndex: 0, index: 1, typeId: deposit.id, body: depositBody },
      {
        height: 2,
        txIndex: 0,
        index: 0,
        typeId: send.id,
        body: { amount: [{ denom: "uakt", amount: "25" }], toAddress: "akash1to", fromAddress: "akash1from" }
      },
      { height: 2, txIndex: 1, index: 0, typeId: deposit.id, body: depositBody },
      { height: 1, txIndex: 0, index: 0, typeId: contractCall.id, body: null },
      { height: 1, txIndex: 0, index: 1, typeId: send.id, body: { amount: [{ denom: "uakt", amount: "1" }] } }
    ]);

    const service = new TransactionQueryService(db, container.resolve(TYPE_REGISTRY), rawMessages, container.resolve(TransactionKeysService));
    return { service, db, rawMessages };
  }
});
