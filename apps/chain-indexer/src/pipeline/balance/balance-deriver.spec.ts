import { describe, expect, it } from "vitest";

import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import { deriveBalanceChanges } from "@src/pipeline/balance/balance-deriver";
import { buildModuleAddressRegistry, deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";
import type { DecodedBlock, DecodedEvent, DecodedTransaction } from "@src/pipeline/decoded-block";

const registry = buildModuleAddressRegistry(AKASH_ADDRESS_PREFIX);
const feeCollector = deriveModuleAddress("fee_collector", AKASH_ADDRESS_PREFIX);

describe("deriveBalanceChanges", () => {
  it("emits a debit and a credit for a simple transfer with correlated counterparties", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1a", amount: "100uakt", msg_index: "0" }, 0),
            event("coin_received", { receiver: "akash1b", amount: "100uakt", msg_index: "0" }, 0),
            event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "100uakt", msg_index: "0" }, 0)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry)).toEqual([
      { address: "akash1a", counterpartyAddress: "akash1b", denom: "uakt", delta: -100n, reason: "transfer", height: 10, txIndex: 0, eventIndex: 0 },
      { address: "akash1b", counterpartyAddress: "akash1a", denom: "uakt", delta: 100n, reason: "transfer", height: 10, txIndex: 0, eventIndex: 1 }
    ]);
  });

  it("assigns a deterministic block-wide event index across txs then block events, expanding per denom in amount order", () => {
    const block = buildBlock({
      transactions: [
        buildTx({ index: 0, events: [event("coin_spent", { spender: "akash1a", amount: "5uakt,3uatom" }, undefined)] }),
        buildTx({ index: 1, events: [event("coin_received", { receiver: "akash1b", amount: "7uakt" }, undefined)] })
      ],
      blockEvents: [event("coin_received", { receiver: "akash1c", amount: "9uakt" }, undefined)]
    });

    expect(
      deriveBalanceChanges(block, registry).map(change => ({
        eventIndex: change.eventIndex,
        address: change.address,
        denom: change.denom,
        delta: change.delta,
        txIndex: change.txIndex
      }))
    ).toEqual([
      { eventIndex: 0, address: "akash1a", denom: "uakt", delta: -5n, txIndex: 0 },
      { eventIndex: 1, address: "akash1a", denom: "uatom", delta: -3n, txIndex: 0 },
      { eventIndex: 2, address: "akash1b", denom: "uakt", delta: 7n, txIndex: 1 },
      { eventIndex: 3, address: "akash1c", denom: "uakt", delta: 9n, txIndex: null }
    ]);
  });

  it("classifies a fee payment to the fee collector and keeps the fee collector only as its counterparty", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1payer", amount: "500uakt" }, undefined),
            event("coin_received", { receiver: feeCollector, amount: "500uakt" }, undefined),
            event("transfer", { sender: "akash1payer", recipient: feeCollector, amount: "500uakt" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry)).toEqual([
      { address: "akash1payer", counterpartyAddress: feeCollector, denom: "uakt", delta: -500n, reason: "fee", height: 10, txIndex: 0, eventIndex: 0 }
    ]);
  });

  it("classifies a block-level inflation mint from the coincident coinbase event", () => {
    const mintModule = deriveModuleAddress("mint", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [],
      blockEvents: [
        event("coinbase", { minter: mintModule, amount: "1000uakt" }, undefined),
        event("coin_received", { receiver: mintModule, amount: "1000uakt" }, undefined)
      ]
    });

    const changes = deriveBalanceChanges(block, registry);
    expect(changes).toEqual([
      { address: mintModule, counterpartyAddress: null, denom: "uakt", delta: 1000n, reason: "mint", height: 10, txIndex: null, eventIndex: 0 }
    ]);
  });

  it("leaves out the mint module's block-level pass-through and the fee collector's and distribution's own legs", () => {
    const mintModule = deriveModuleAddress("mint", AKASH_ADDRESS_PREFIX);
    const distribution = deriveModuleAddress("distribution", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [],
      blockEvents: [
        event("coin_spent", { spender: feeCollector, amount: "1000uakt" }, undefined),
        event("coin_received", { receiver: distribution, amount: "1000uakt" }, undefined),
        event("transfer", { sender: feeCollector, recipient: distribution, amount: "1000uakt" }, undefined),
        event("coinbase", { minter: mintModule, amount: "1000uakt" }, undefined),
        event("coin_received", { receiver: mintModule, amount: "1000uakt" }, undefined),
        event("coin_spent", { spender: mintModule, amount: "1000uakt" }, undefined),
        event("coin_received", { receiver: feeCollector, amount: "1000uakt" }, undefined),
        event("transfer", { sender: mintModule, recipient: feeCollector, amount: "1000uakt" }, undefined)
      ]
    });

    expect(deriveBalanceChanges(block, registry)).toEqual([]);
  });

  it("keeps the event index the legs it keeps would have had with the untracked accounts' legs included", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1payer", amount: "5uakt" }, undefined),
            event("coin_received", { receiver: feeCollector, amount: "5uakt" }, undefined),
            event("coin_received", { receiver: "akash1b", amount: "7uakt" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(({ address, eventIndex }) => ({ address, eventIndex }))).toEqual([
      { address: "akash1payer", eventIndex: 0 },
      { address: "akash1b", eventIndex: 2 }
    ]);
  });

  it("keeps a transaction's legs that cancel each other out", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1self", amount: "5uakt" }, undefined),
            event("coin_received", { receiver: "akash1self", amount: "5uakt" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(change => change.delta)).toEqual([-5n, 5n]);
  });

  it("classifies a debit coincident with a burn event as a burn", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1burner", amount: "42uakt" }, undefined),
            event("burn", { burner: "akash1burner", amount: "42uakt" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry)[0]).toMatchObject({ reason: "burn", delta: -42n });
  });

  it("applies the slash reason only to the coincident burn leg, leaving the block's inflation mint a mint", () => {
    const mintModule = deriveModuleAddress("mint", AKASH_ADDRESS_PREFIX);
    const bondedPool = deriveModuleAddress("bonded_tokens_pool", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [],
      blockEvents: [
        event("coinbase", { minter: mintModule, amount: "1000uakt" }, undefined),
        event("coin_received", { receiver: mintModule, amount: "1000uakt" }, undefined),
        event("slash", { address: "akashvalcons1jailed", amount: "50uakt" }, undefined),
        event("coin_spent", { spender: bondedPool, amount: "50uakt" }, undefined),
        event("burn", { burner: bondedPool, amount: "50uakt" }, undefined)
      ]
    });

    const byAddress = new Map(deriveBalanceChanges(block, registry).map(change => [change.address, change.reason]));
    expect(byAddress.get(mintModule)).toBe("mint");
    expect(byAddress.get(bondedPool)).toBe("slash");
  });

  it("leaves an unrelated module burn a burn when it shares a block scope with a validator slash", () => {
    const bondedPool = deriveModuleAddress("bonded_tokens_pool", AKASH_ADDRESS_PREFIX);
    const govModule = deriveModuleAddress("gov", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [],
      blockEvents: [
        event("slash", { address: "akashvalcons1jailed", amount: "50uakt" }, undefined),
        event("coin_spent", { spender: bondedPool, amount: "50uakt" }, undefined),
        event("burn", { burner: bondedPool, amount: "50uakt" }, undefined),
        event("coin_spent", { spender: govModule, amount: "10uakt" }, undefined),
        event("burn", { burner: govModule, amount: "10uakt" }, undefined)
      ]
    });

    const byAddress = new Map(deriveBalanceChanges(block, registry).map(change => [change.address, change.reason]));
    expect(byAddress.get(bondedPool)).toBe("slash");
    expect(byAddress.get(govModule)).toBe("burn");
  });

  it("correlates each debit to the transfer of matching amount when one sender pays several recipients in a block", () => {
    const escrow = deriveModuleAddress("escrow", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [],
      blockEvents: [
        event("transfer", { sender: escrow, recipient: "akash1providerA", amount: "100uakt" }, undefined),
        event("transfer", { sender: escrow, recipient: "akash1providerB", amount: "50uakt" }, undefined),
        event("coin_spent", { spender: escrow, amount: "100uakt" }, undefined),
        event("coin_spent", { spender: escrow, amount: "50uakt" }, undefined),
        event("coin_received", { receiver: "akash1providerA", amount: "100uakt" }, undefined),
        event("coin_received", { receiver: "akash1providerB", amount: "50uakt" }, undefined)
      ]
    });

    const debits = deriveBalanceChanges(block, registry).filter(change => change.address === escrow);
    expect(debits.find(change => change.delta === -100n)?.counterpartyAddress).toBe("akash1providerA");
    expect(debits.find(change => change.delta === -50n)?.counterpartyAddress).toBe("akash1providerB");
  });

  it("labels the payout of a commission withdrawal as commission and the reward withdrawn by the message before it as a reward", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            ...distributionPayout({ recipient: "akash1val", amount: "8uakt", msgIndex: 0 }),
            event("withdraw_rewards", { amount: "8uakt", validator: "akashvaloper1val", msg_index: "0" }, 0),
            ...distributionPayout({ recipient: "akash1val", amount: "8uakt", msgIndex: 1 }),
            event("withdraw_commission", { amount: "8uakt", msg_index: "1" }, 1)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(change => change.reason)).toEqual(["reward", "commission"]);
  });

  it("labels rewards and commission in a transaction of a chain version whose events name no message", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1val", amount: "5000uakt" }, undefined),
            event("coin_received", { receiver: feeCollector, amount: "5000uakt" }, undefined),
            event("transfer", { sender: "akash1val", recipient: feeCollector, amount: "5000uakt" }, undefined),
            ...distributionPayout({ recipient: "akash1val", amount: "1012002uakt", msgIndex: undefined }),
            event("withdraw_rewards", { amount: "1012002uakt", validator: "akashvaloper1val" }, undefined),
            ...distributionPayout({ recipient: "akash1val", amount: "1533124uakt", msgIndex: undefined }),
            event("withdraw_commission", { amount: "1533124uakt" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(change => [change.delta, change.reason])).toEqual([
      [-5000n, "fee"],
      [1012002n, "reward"],
      [1533124n, "commission"]
    ]);
  });

  it("labels a payment into the community pool as a transfer", () => {
    const distribution = deriveModuleAddress("distribution", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("coin_spent", { spender: "akash1funder", amount: "40uakt", msg_index: "0" }, 0),
            event("coin_received", { receiver: distribution, amount: "40uakt", msg_index: "0" }, 0),
            event("transfer", { sender: "akash1funder", recipient: distribution, amount: "40uakt", msg_index: "0" }, 0)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(change => [change.address, change.delta, change.reason])).toEqual([["akash1funder", -40n, "transfer"]]);
  });

  it("numbers the movements in transaction order whatever order the block lists its transactions in", () => {
    const block = buildBlock({
      transactions: [
        buildTx({ index: 1, events: [event("coin_received", { receiver: "akash1second", amount: "7uakt" }, undefined)] }),
        buildTx({ index: 0, events: [event("coin_spent", { spender: "akash1first", amount: "5uakt" }, undefined)] })
      ]
    });

    expect(deriveBalanceChanges(block, registry).map(change => [change.eventIndex, change.address])).toEqual([
      [0, "akash1first"],
      [1, "akash1second"]
    ]);
  });

  it("labels what the distribution module pays out at the end of a block as a transfer", () => {
    const block = buildBlock({ transactions: [], blockEvents: distributionPayout({ recipient: "akash1grantee", amount: "900uakt", msgIndex: undefined }) });

    expect(deriveBalanceChanges(block, registry).map(change => [change.address, change.reason])).toEqual([["akash1grantee", "transfer"]]);
  });

  it("ignores transfer, coinbase and message events as delta sources", () => {
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          events: [
            event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "1uakt" }, undefined),
            event("message", { action: "/cosmos.bank.v1beta1.MsgSend" }, undefined)
          ]
        })
      ]
    });

    expect(deriveBalanceChanges(block, registry)).toEqual([]);
  });

  function buildBlock(input: { transactions: DecodedTransaction[]; blockEvents?: DecodedEvent[] }): DecodedBlock {
    return {
      height: 10,
      datetime: new Date("2026-08-11T00:00:00Z"),
      hash: Buffer.alloc(0),
      parentHash: null,
      proposerAddress: "PROPOSER",
      transactions: input.transactions,
      blockEvents: input.blockEvents ?? [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: null
    };
  }

  function buildTx(input: { index: number; events: DecodedEvent[]; messages?: DecodedTransaction["messages"] }): DecodedTransaction {
    return {
      index: input.index,
      hash: Buffer.alloc(0),
      code: 0,
      gasUsed: 0,
      gasWanted: 0,
      fee: [],
      messages: input.messages ?? [],
      events: input.events,
      signerAddresses: [],
      feePayer: null,
      feeGranter: null,
      memo: null,
      timeoutHeight: null,
      signers: [],
      codespace: null,
      errorLog: null,
      explorerEvents: []
    };
  }

  function distributionPayout(input: { recipient: string; amount: string; msgIndex: number | undefined }): DecodedEvent[] {
    const distribution = deriveModuleAddress("distribution", AKASH_ADDRESS_PREFIX);

    return [
      event("coin_spent", { spender: distribution, amount: input.amount }, input.msgIndex),
      event("coin_received", { receiver: input.recipient, amount: input.amount }, input.msgIndex),
      event("transfer", { sender: distribution, recipient: input.recipient, amount: input.amount }, input.msgIndex)
    ];
  }

  function event(type: string, attributes: Record<string, string>, msgIndex: number | undefined): DecodedEvent {
    return msgIndex === undefined ? { type, attributes } : { type, attributes, msgIndex };
  }
});
