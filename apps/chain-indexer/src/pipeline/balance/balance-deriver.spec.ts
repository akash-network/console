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

  it("classifies a distribution reward withdrawal using the message type at the coin's msg index", () => {
    const distribution = deriveModuleAddress("distribution", AKASH_ADDRESS_PREFIX);
    const block = buildBlock({
      transactions: [
        buildTx({
          index: 0,
          messages: [{ index: 0, typeUrl: "/cosmos.distribution.v1beta1.MsgWithdrawValidatorCommission", body: null }],
          events: [
            event("coin_spent", { spender: distribution, amount: "8uakt", msg_index: "0" }, 0),
            event("coin_received", { receiver: "akash1val", amount: "8uakt", msg_index: "0" }, 0),
            event("transfer", { sender: distribution, recipient: "akash1val", amount: "8uakt", msg_index: "0" }, 0)
          ]
        })
      ]
    });

    const creditToValidator = deriveBalanceChanges(block, registry).find(change => change.address === "akash1val");
    expect(creditToValidator?.reason).toBe("commission");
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
      explorerBlockEvents: []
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

  function event(type: string, attributes: Record<string, string>, msgIndex: number | undefined): DecodedEvent {
    return msgIndex === undefined ? { type, attributes } : { type, attributes, msgIndex };
  }
});
