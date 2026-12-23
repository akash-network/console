import { Registry } from "@cosmjs/proto-signing";
import { defaultRegistryTypes } from "@cosmjs/stargate";
import { MsgExec } from "cosmjs-types/cosmos/authz/v1beta1/tx";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { AuthInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { MsgAcknowledgement, MsgRecvPacket, MsgTimeout } from "cosmjs-types/ibc/core/channel/v1/tx";
import { MsgUpdateClient } from "cosmjs-types/ibc/core/client/v1/tx";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { envSchema } from "@src/config/env.config";
import { BlockDecoderService } from "@src/pipeline/block-decoder.service";
import type { RpcBlockResult, RpcBlockResultsResult, RpcEvent, RpcTxResult } from "@src/rpc/rpc-types";

describe(BlockDecoderService.name, () => {
  it("decodes block metadata with hashes as buffers", () => {
    const { decoder } = setup();

    const decoded = decoder.decode(buildBlock({ txs: [] }), buildBlockResults([]));

    expect(decoded.height).toBe(1234);
    expect(decoded.datetime).toEqual(new Date("2026-08-11T00:00:00Z"));
    expect(decoded.hash).toEqual(Buffer.from("aa".repeat(32), "hex"));
    expect(decoded.parentHash).toEqual(Buffer.from("bb".repeat(32), "hex"));
    expect(decoded.proposerAddress).toBe("PROPOSER");
    expect(decoded.transactions).toEqual([]);
  });

  it("decodes a transaction with its sha256 hash, gas, fee, and typed message body", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "51000", gas_wanted: "70000" }]));

    const [tx] = decoded.transactions;
    expect(tx.hash).toEqual(createHash("sha256").update(rawTx).digest());
    expect(tx.code).toBe(0);
    expect(tx.gasUsed).toBe(51000);
    expect(tx.gasWanted).toBe(70000);
    expect(tx.fee).toEqual([{ denom: "uakt", amount: "5000" }]);
    expect(tx.messages).toHaveLength(1);
    expect(tx.messages[0].typeUrl).toBe("/cosmos.bank.v1beta1.MsgSend");
    expect(tx.messages[0].body).toMatchObject({
      fromAddress: "akash1from",
      toAddress: "akash1to",
      amount: [{ denom: "uakt", amount: "42" }]
    });
  });

  it("marks message types missing from the registry as decode failures with their raw bytes", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx("/akash.unknown.v1.MsgMystery");

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.typeUrl).toBe("/akash.unknown.v1.MsgMystery");
    expect(message.body).toBeNull();
    expect(message.decodeFailure?.error).toContain("Unregistered type url");
    expect(message.decodeFailure?.raw).toEqual(encodeMsgSendValue());
  });

  it("marks registered message types with undecodable bytes as decode failures", () => {
    const { decoder } = setup();
    const corruptBytes = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    const rawTx = buildMsgSendTx("/cosmos.bank.v1beta1.MsgSend", corruptBytes);

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.body).toBeNull();
    expect(message.decodeFailure?.raw).toEqual(corruptBytes);
    expect(message.decodeFailure?.error).toBeTruthy();
  });

  it("skips ignored message types without marking a decode failure", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx("/cosmwasm.wasm.v1.MsgExecuteContract");

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.body).toBeNull();
    expect(message.decodeFailure).toBeUndefined();
  });

  it("stores a null body without a decode failure when the decoded message exceeds the size cap", () => {
    const { decoder } = setup({ maxBodyBytes: 10 });
    const rawTx = buildMsgSendTx();

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    expect(decoded.transactions[0].messages[0].body).toBeNull();
    expect(decoded.transactions[0].messages[0].decodeFailure).toBeUndefined();
  });

  it("stores a client update without the other chain's header, even one larger than the size cap", () => {
    const { decoder } = setup({ maxBodyBytes: 1_000 });
    const clientUpdate = MsgUpdateClient.fromPartial({
      clientId: "07-tendermint-17",
      clientMessage: { typeUrl: "/ibc.lightclients.tendermint.v1.Header", value: new Uint8Array(5_000) },
      signer: "akash1relayer"
    });
    const rawTx = buildMsgSendTx("/ibc.core.client.v1.MsgUpdateClient", MsgUpdateClient.encode(clientUpdate).finish());

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.body).toEqual({ clientId: "07-tendermint-17", signer: "akash1relayer" });
    expect(message.decodeFailure).toBeUndefined();
  });

  it.each([
    [
      "/ibc.core.channel.v1.MsgRecvPacket",
      "proofCommitment",
      MsgRecvPacket.encode(
        MsgRecvPacket.fromPartial({ packet: { sequence: 7n, sourceChannel: "channel-17" }, proofCommitment: new Uint8Array(2_000), signer: "akash1relayer" })
      )
    ],
    [
      "/ibc.core.channel.v1.MsgAcknowledgement",
      "proofAcked",
      MsgAcknowledgement.encode(
        MsgAcknowledgement.fromPartial({ packet: { sequence: 7n, sourceChannel: "channel-17" }, proofAcked: new Uint8Array(2_000), signer: "akash1relayer" })
      )
    ],
    [
      "/ibc.core.channel.v1.MsgTimeout",
      "proofUnreceived",
      MsgTimeout.encode(
        MsgTimeout.fromPartial({ packet: { sequence: 7n, sourceChannel: "channel-17" }, proofUnreceived: new Uint8Array(2_000), signer: "akash1relayer" })
      )
    ]
  ])("stores %s without its %s and keeps the packet and the signer", (typeUrl, proofField, encoded) => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx(typeUrl, encoded.finish());

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.body).not.toHaveProperty(proofField);
    expect(message.body).toMatchObject({
      packet: { sequence: "7", sourceChannel: "channel-17" },
      proofHeight: { revisionNumber: "0", revisionHeight: "0" },
      signer: "akash1relayer"
    });
  });

  it("throws when the tx results count does not match the block txs", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();

    expect(() => decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), { height: "1234", txs_results: null })).toThrow(
      "Block 1234 has 1 txs but 0 tx results"
    );
  });

  it("records the memo, timeout height, fee payer and granter, and signers of a transaction", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx(undefined, undefined, {
      memo: "invoice 7",
      timeoutHeight: 2_000n,
      payer: "akash1payer",
      granter: "akash1granter",
      sequences: [9n]
    });
    const txResult = { code: 0, gas_used: "1", gas_wanted: "1", events: [event("tx", { acc_seq: "akash1signer/9" })] };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx).toMatchObject({
      memo: "invoice 7",
      timeoutHeight: "2000",
      feePayer: "akash1payer",
      feeGranter: "akash1granter",
      signers: [{ address: "akash1signer", sequence: "9" }]
    });
  });

  it("leaves unset transaction metadata null instead of empty", () => {
    const { decoder } = setup();

    const [tx] = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([{ code: 0 }])).transactions;

    expect(tx).toMatchObject({ memo: null, timeoutHeight: null, feePayer: null, feeGranter: null, signers: [], codespace: null, errorLog: null });
  });

  it("keeps a failed transaction's error and codespace", () => {
    const { decoder } = setup();
    const txResult = { code: 5, codespace: "sdk", log: "insufficient funds: 1uakt is smaller than 5uakt", gas_used: "1", gas_wanted: "1" };

    const [tx] = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx).toMatchObject({ code: 5, codespace: "sdk", errorLog: "insufficient funds: 1uakt is smaller than 5uakt" });
  });

  it("keeps a uint64 timeout height exactly and clamps an out-of-range gas value", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx(undefined, undefined, { timeoutHeight: 18_446_744_073_709_551_615n });
    const txResult = { code: 0, gas_used: "1", gas_wanted: "18446744073709551615" };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx).toMatchObject({ timeoutHeight: "18446744073709551615", gasWanted: Number.MAX_SAFE_INTEGER });
  });

  it("drops NUL characters from the memo, the error and event attributes", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx(undefined, undefined, { memo: "a\u0000b" });
    const txResult = {
      code: 5,
      codespace: "sd\u0000k",
      log: "bad\u0000",
      gas_used: "1",
      gas_wanted: "1",
      events: [event("transfer", { recipient: "akash1to\u0000" })]
    };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx).toMatchObject({ memo: "ab", codespace: "sdk", errorLog: "bad", events: [{ type: "transfer", attributes: { recipient: "akash1to" } }] });
  });

  it("drops a successful transaction's log, which only repeats its events", () => {
    const { decoder } = setup();
    const txResult = { code: 0, codespace: "", log: '[{"msg_index":0,"events":[]}]', gas_used: "1", gas_wanted: "1" };

    const [tx] = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx).toMatchObject({ codespace: null, errorLog: null });
  });

  it("marks failed transactions with their error code", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 11, gas_used: "70000", gas_wanted: "70000" }]));

    expect(decoded.transactions[0].code).toBe(11);
  });

  it("captures relevant tx events with their msg_index and drops irrelevant ones", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();
    const txResult: RpcTxResult = {
      code: 0,
      gas_used: "0",
      gas_wanted: "0",
      events: [
        event("coin_spent", { spender: "akash1from", amount: "42uakt", msg_index: "0" }),
        event("tx", { fee: "5000uakt" }),
        event("message", { action: "/cosmos.bank.v1beta1.MsgSend" }),
        event("coin_received", { receiver: "akash1to", amount: "42uakt", msg_index: "0" })
      ]
    };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx.events).toEqual([
      { type: "coin_spent", attributes: { spender: "akash1from", amount: "42uakt", msg_index: "0" }, msgIndex: 0 },
      { type: "coin_received", attributes: { receiver: "akash1to", amount: "42uakt", msg_index: "0" }, msgIndex: 0 }
    ]);
  });

  it("normalizes base64-encoded event attributes", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();
    const txResult: RpcTxResult = {
      code: 0,
      gas_used: "0",
      gas_wanted: "0",
      events: [event("coin_spent", { "c3BlbmRlcg==": "YWthc2gxZnJvbQ==" })]
    };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx.events[0].attributes).toEqual({ spender: "akash1from" });
  });

  it("captures the events a proposal's submission and deposits are read from", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();
    const events = ["submit_proposal", "proposal_deposit", "proposal_vote"].map(type => event(type, { proposal_id: "335" }));
    const txResult: RpcTxResult = { code: 0, gas_used: "0", gas_wanted: "0", events };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx.events.map(({ type }) => type)).toEqual(["submit_proposal", "proposal_deposit"]);
  });

  it("keeps a failed transaction's fee coin events", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();
    const txResult: RpcTxResult = {
      code: 11,
      gas_used: "70000",
      gas_wanted: "70000",
      events: [
        event("coin_spent", { spender: "akash1payer", amount: "5000uakt" }),
        event("coin_received", { receiver: "akash1feecollector", amount: "5000uakt" })
      ]
    };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx.code).toBe(11);
    expect(tx.events.map(e => e.type)).toEqual(["coin_spent", "coin_received"]);
  });

  it("captures akash close events for the deployment handler", () => {
    const { decoder } = setup();
    const rawTx = buildMsgSendTx();
    const txResult: RpcTxResult = {
      code: 0,
      gas_used: "0",
      gas_wanted: "0",
      events: [
        event("akash.v1", { action: "deployment-closed", owner: "akash1owner", dseq: "3" }),
        event("akash.deployment.v1.EventDeploymentClosed", { id: '{"owner":"akash1owner","dseq":"3"}' }),
        event("akash.market.v1.EventLeaseClosed", { id: '{"owner":"akash1owner","dseq":"3","gseq":1,"oseq":1,"provider":"akash1prov"}' })
      ]
    };

    const [tx] = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([txResult])).transactions;

    expect(tx.events.map(e => e.type)).toEqual(["akash.v1", "akash.deployment.v1.EventDeploymentClosed", "akash.market.v1.EventLeaseClosed"]);
  });

  it("additively decodes MsgExec inner messages, recursing into nested execs", () => {
    const { decoder } = setup();
    const innerExec = MsgExec.encode(
      MsgExec.fromPartial({ grantee: "akash1inner", msgs: [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: encodeMsgSendValue() }] })
    ).finish();
    const outerExec = MsgExec.encode(
      MsgExec.fromPartial({ grantee: "akash1outer", msgs: [{ typeUrl: "/cosmos.authz.v1beta1.MsgExec", value: innerExec }] })
    ).finish();
    const rawTx = buildMsgSendTx("/cosmos.authz.v1beta1.MsgExec", outerExec);

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const body = decoded.transactions[0].messages[0].body as {
      msgs: Array<{ typeUrl: string; value: string; decoded: { msgs: Array<{ decoded: unknown }> } }>;
    };
    expect(body.msgs[0].typeUrl).toBe("/cosmos.authz.v1beta1.MsgExec");
    expect(body.msgs[0].value).toBe(Buffer.from(innerExec).toString("base64"));
    expect(body.msgs[0].decoded.msgs[0].decoded).toMatchObject({ fromAddress: "akash1from", toAddress: "akash1to" });
  });

  it("marks undecodable MsgExec inner messages with a null decoded field without failing the exec", () => {
    const { decoder } = setup();
    const exec = MsgExec.encode(
      MsgExec.fromPartial({ grantee: "akash1outer", msgs: [{ typeUrl: "/akash.unknown.v1.MsgMystery", value: new Uint8Array([1, 2, 3]) }] })
    ).finish();
    const rawTx = buildMsgSendTx("/cosmos.authz.v1beta1.MsgExec", exec);

    const decoded = decoder.decode(buildBlock({ txs: [rawTx.toString("base64")] }), buildBlockResults([{ code: 0, gas_used: "0", gas_wanted: "0" }]));

    const [message] = decoded.transactions[0].messages;
    expect(message.decodeFailure).toBeUndefined();
    expect((message.body as { msgs: Array<{ decoded: unknown }> }).msgs[0].decoded).toBeNull();
  });

  it("keeps every transaction event for the explorer and only the non-recurring block events", () => {
    const { decoder } = setup();
    const txResult = { code: 0, events: [event("tx", { acc_seq: "akash1a/1" }), event("transfer", { amount: "1uakt" })] };
    const blockEvents = { finalize_block_events: [event("commission", { amount: "1uakt" }), event("complete_unbonding", { amount: "5uakt" })] };

    const decoded = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([txResult], blockEvents));

    expect(decoded.transactions[0].explorerEvents.map(e => e.type)).toEqual(["tx", "transfer"]);
    expect(decoded.explorerBlockEvents).toEqual([{ index: 1, type: "complete_unbonding", msgIndex: null, attributes: [["amount", "5uakt"]] }]);
  });

  it("prefers finalize_block_events for block-level events", () => {
    const { decoder } = setup();

    const decoded = decoder.decode(
      buildBlock({ txs: [] }),
      buildBlockResults([], {
        finalize_block_events: [event("coinbase", { minter: "akash1mint", amount: "10uakt" })],
        begin_block_events: [event("transfer", { sender: "ignored", recipient: "ignored", amount: "1uakt" })]
      })
    );

    expect(decoded.blockEvents).toEqual([{ type: "coinbase", attributes: { minter: "akash1mint", amount: "10uakt" } }]);
  });

  it("captures every native bme block event, including the vault funding that marks the upgrade block", () => {
    const { decoder } = setup();

    const decoded = decoder.decode(
      buildBlock({ txs: [] }),
      buildBlockResults([], {
        finalize_block_events: [
          event("akash.bme.v1.EventLedgerRecordExecuted", { id: '{"denom":"uakt","to_denom":"uact","source":"bme","height":100,"sequence":1}' }),
          event("akash.bme.v1.EventMintStatusChange", { previous_status: '"mint_status_healthy"', new_status: '"mint_status_warning"' }),
          event("akash.bme.v1.EventLedgerRecordCanceled", { cancel_reason: '"epsilon"' }),
          event("akash.bme.v1.EventVaultFunded", { source: '"bme"' }),
          event("akash.provider.v1beta4.EventProviderCreated", { owner: '"akash1p"' })
        ]
      })
    );

    expect(decoded.blockEvents.map(e => e.type)).toEqual([
      "akash.bme.v1.EventLedgerRecordExecuted",
      "akash.bme.v1.EventMintStatusChange",
      "akash.bme.v1.EventLedgerRecordCanceled",
      "akash.bme.v1.EventVaultFunded"
    ]);
  });

  it("captures the sink events of a transaction and of the block, so the Solana transfers can be derived", () => {
    const { decoder } = setup();
    const sinkEventTypes = [
      "EventTotalsUpdated",
      "EventTransferCreated",
      "EventVoidOrdered",
      "EventMintConfirmed",
      "EventVoidConfirmed",
      "EventReportConflict",
      "EventOutcomeReported",
      "EventTransferResolved",
      "EventTransferRefunded"
    ].map(name => `akash.sink.v1.${name}`);
    const txResult = { code: 0, events: [...sinkEventTypes.map(type => event(type, { id: "{}" })), event("akash.sink.v1.EventVoidVetoed", { id: "{}" })] };

    const decoded = decoder.decode(
      buildBlock({ txs: [buildMsgSendTx().toString("base64")] }),
      buildBlockResults([txResult], { finalize_block_events: [event("akash.sink.v1.EventTotalsUpdated", { mode: "EndBlock" })] })
    );

    expect(decoded.transactions[0].events.map(e => e.type)).toEqual(sinkEventTypes);
    expect(decoded.blockEvents).toEqual([{ type: "akash.sink.v1.EventTotalsUpdated", attributes: { mode: "EndBlock" } }]);
  });

  it("captures the unbond and unbonding cancellation events of a transaction for the unbonding log", () => {
    const { decoder } = setup();
    const txResult = {
      code: 0,
      events: [
        event("unbond", { delegator: "akash1d", amount: "5uakt" }),
        event("cancel_unbonding_delegation", { delegator: "akash1d", creation_height: "9" }),
        event("complete_unbonding", { delegator: "akash1d" })
      ]
    };

    const decoded = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([txResult]));

    expect(decoded.transactions[0].events).toEqual([
      { type: "unbond", attributes: { delegator: "akash1d", amount: "5uakt" } },
      { type: "cancel_unbonding_delegation", attributes: { delegator: "akash1d", creation_height: "9" } }
    ]);
  });

  it("captures a commission withdrawal's event so the ledger can tell its payout from a reward", () => {
    const { decoder } = setup();
    const txResult = {
      code: 0,
      events: [event("withdraw_rewards", { amount: "7uakt", validator: "akashvaloper1v" }), event("withdraw_commission", { amount: "5uakt" })]
    };

    const decoded = decoder.decode(buildBlock({ txs: [buildMsgSendTx().toString("base64")] }), buildBlockResults([txResult]));

    expect(decoded.transactions[0].events).toEqual([{ type: "withdraw_commission", attributes: { amount: "5uakt" } }]);
  });

  it("captures oracle price events so the ACT migration can track the conversion rate", () => {
    const { decoder } = setup();

    const decoded = decoder.decode(
      buildBlock({ txs: [] }),
      buildBlockResults([], {
        finalize_block_events: [event("akash.oracle.v1.EventPriceData", { id: '{"denom":"akt","base_denom":"usd"}', data: '{"price":"0.62","timestamp":"t"}' })]
      })
    );

    expect(decoded.blockEvents.map(e => e.type)).toEqual(["akash.oracle.v1.EventPriceData"]);
  });

  it("falls back to begin and end block events when finalize is absent", () => {
    const { decoder } = setup();

    const decoded = decoder.decode(
      buildBlock({ txs: [] }),
      buildBlockResults([], {
        begin_block_events: [event("coin_received", { receiver: "akash1begin", amount: "1uakt" })],
        end_block_events: [event("coin_spent", { spender: "akash1end", amount: "2uakt" })]
      })
    );

    expect(decoded.blockEvents.map(e => e.type)).toEqual(["coin_received", "coin_spent"]);
  });

  it("names the previous height's precommits, including the absent ones the block's liveness events name", () => {
    const { decoder } = setup();
    const block = buildBlock({ txs: [] });
    block.block.last_commit = {
      height: "1233",
      signatures: [
        { block_id_flag: 2, validator_address: "B1852D17FA66B5382A8F770725CC5B228B357750" },
        { block_id_flag: 1, validator_address: "" }
      ]
    };

    const decoded = decoder.decode(
      block,
      buildBlockResults([], {
        begin_block_events: [event("liveness", { address: "akashvalcons18wxt8n6tvsy3zf3q3yvq6aa98kwpnd8wrlgw6m", missed_blocks: "1" })]
      })
    );

    expect(decoded.lastCommit).toEqual({
      height: 1233,
      signed: ["B1852D17FA66B5382A8F770725CC5B228B357750"],
      nil: [],
      missed: ["3B8CB3CF4B640911262089180D77A53D9C19B4EE"],
      unidentifiedMissedCount: 0
    });
    expect(decoded.blockEvents).toEqual([]);
  });

  it("reads the voting powers the block changed", () => {
    const { decoder } = setup();
    const results = buildBlockResults([], {
      validator_updates: [{ pub_key: { Sum: { value: { ed25519: "7AaTbVWTaspcBBsJHHoxGx8wZb0rZbYL4l7QkQT+uPM=" } } }, power: "9994017" }]
    });

    expect(decoder.decode(buildBlock({ txs: [] }), results).validatorPowers).toEqual([
      { hexAddress: "B1852D17FA66B5382A8F770725CC5B228B357750", power: 9994017 }
    ]);
  });

  function setup(input?: { maxBodyBytes?: number }) {
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      ...(input?.maxBodyBytes ? { MESSAGE_BODY_MAX_BYTES: input.maxBodyBytes } : {})
    });
    const decoder = new BlockDecoderService(new Registry(defaultRegistryTypes), config);
    return { decoder };
  }

  function buildBlock(input: { txs: string[] }): RpcBlockResult {
    return {
      block_id: { hash: "AA".repeat(32) },
      block: {
        header: {
          height: "1234",
          time: "2026-08-11T00:00:00Z",
          proposer_address: "PROPOSER",
          last_block_id: { hash: "BB".repeat(32) }
        },
        data: { txs: input.txs }
      }
    };
  }

  function buildBlockResults(
    txsResults: RpcTxResult[],
    blockEvents?: Partial<Pick<RpcBlockResultsResult, "finalize_block_events" | "begin_block_events" | "end_block_events">>
  ): RpcBlockResultsResult {
    return { height: "1234", txs_results: txsResults, ...blockEvents };
  }

  function event(type: string, attributes: Record<string, string>): RpcEvent {
    return { type, attributes: Object.entries(attributes).map(([key, value]) => ({ key, value })) };
  }

  function encodeMsgSendValue(): Uint8Array {
    return MsgSend.encode({
      fromAddress: "akash1from",
      toAddress: "akash1to",
      amount: [{ denom: "uakt", amount: "42" }]
    }).finish();
  }

  function buildMsgSendTx(
    typeUrl = "/cosmos.bank.v1beta1.MsgSend",
    messageValue = encodeMsgSendValue(),
    extras: { memo?: string; timeoutHeight?: bigint; payer?: string; granter?: string; sequences?: bigint[] } = {}
  ): Buffer {
    const bodyBytes = TxBody.encode(
      TxBody.fromPartial({ messages: [{ typeUrl, value: messageValue }], memo: extras.memo ?? "", timeoutHeight: extras.timeoutHeight ?? 0n })
    ).finish();
    const authInfoBytes = AuthInfo.encode(
      AuthInfo.fromPartial({
        fee: { amount: [{ denom: "uakt", amount: "5000" }], gasLimit: 70_000n, payer: extras.payer ?? "", granter: extras.granter ?? "" },
        signerInfos: (extras.sequences ?? []).map(sequence => ({ sequence }))
      })
    ).finish();

    return Buffer.from(TxRaw.encode(TxRaw.fromPartial({ bodyBytes, authInfoBytes, signatures: [new Uint8Array(64)] })).finish());
  }
});
