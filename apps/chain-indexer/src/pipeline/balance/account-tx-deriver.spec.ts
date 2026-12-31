import { describe, expect, it } from "vitest";

import { AKASH_ADDRESS_PREFIX } from "@src/genesis/genesis-address";
import type { DerivedAccountTx } from "@src/pipeline/balance/account-tx-deriver";
import { deriveAccountTxs } from "@src/pipeline/balance/account-tx-deriver";
import { decodeRoles } from "@src/pipeline/balance/account-tx-roles";
import { deriveModuleAddress } from "@src/pipeline/balance/module-address-registry";
import type { DecodedBlock, DecodedEvent, DecodedTransaction } from "@src/pipeline/decoded-block";

describe("deriveAccountTxs", () => {
  it("records each signer of a transaction with the signer role", () => {
    const block = buildBlock([buildTx({ index: 0, signerAddresses: ["akash1signer1", "akash1signer2"] })]);

    expect(readable(deriveAccountTxs(block))).toEqual([
      { address: "akash1signer1", height: 10, txIndex: 0, roles: ["signer"] },
      { address: "akash1signer2", height: 10, txIndex: 0, roles: ["signer"] }
    ]);
  });

  it("records the sender and recipient of a transfer event with their roles", () => {
    const block = buildBlock([buildTx({ index: 0, events: [event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "1uakt" })] })]);

    expect(readable(deriveAccountTxs(block))).toEqual([
      { address: "akash1a", height: 10, txIndex: 0, roles: ["sender"] },
      { address: "akash1b", height: 10, txIndex: 0, roles: ["receiver"] }
    ]);
  });

  it("folds every role an address played in a transaction into one row", () => {
    const block = buildBlock([
      buildTx({
        index: 0,
        signerAddresses: ["akash1a", "akash1a"],
        events: [
          event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "1uakt" }),
          event("transfer", { sender: "akash1b", recipient: "akash1a", amount: "2uakt" })
        ]
      })
    ]);

    expect(readable(deriveAccountTxs(block))).toEqual([
      { address: "akash1a", height: 10, txIndex: 0, roles: ["receiver", "sender", "signer"] },
      { address: "akash1b", height: 10, txIndex: 0, roles: ["receiver", "sender"] }
    ]);
  });

  it("keeps the same address distinct across transactions", () => {
    const block = buildBlock([
      buildTx({ index: 0, signerAddresses: ["akash1a"] }),
      buildTx({ index: 1, events: [event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "1uakt" })] })
    ]);

    expect(readable(deriveAccountTxs(block))).toEqual([
      { address: "akash1a", height: 10, txIndex: 0, roles: ["signer"] },
      { address: "akash1a", height: 10, txIndex: 1, roles: ["sender"] },
      { address: "akash1b", height: 10, txIndex: 1, roles: ["receiver"] }
    ]);
  });

  it("leaves out the fee collector and the distribution module", () => {
    const feeCollector = deriveModuleAddress("fee_collector", AKASH_ADDRESS_PREFIX);
    const distribution = deriveModuleAddress("distribution", AKASH_ADDRESS_PREFIX);
    const block = buildBlock([
      buildTx({
        index: 0,
        signerAddresses: ["akash1a"],
        events: [
          event("transfer", { sender: "akash1a", recipient: feeCollector, amount: "1uakt" }),
          event("transfer", { sender: distribution, recipient: "akash1a", amount: "2uakt" })
        ]
      })
    ]);

    expect(readable(deriveAccountTxs(block))).toEqual([{ address: "akash1a", height: 10, txIndex: 0, roles: ["receiver", "sender", "signer"] }]);
  });

  it("ignores block-level transfer events, which have no transaction to attribute", () => {
    const block: DecodedBlock = { ...buildBlock([]), blockEvents: [event("transfer", { sender: "akash1a", recipient: "akash1b", amount: "1uakt" })] };

    expect(deriveAccountTxs(block)).toEqual([]);
  });

  function buildBlock(transactions: DecodedTransaction[]): DecodedBlock {
    return {
      height: 10,
      datetime: new Date("2026-08-11T00:00:00Z"),
      hash: Buffer.alloc(0),
      parentHash: null,
      proposerAddress: "PROPOSER",
      transactions,
      blockEvents: [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: null
    };
  }

  function buildTx(input: { index: number; signerAddresses?: string[]; events?: DecodedEvent[] }): DecodedTransaction {
    return {
      index: input.index,
      hash: Buffer.alloc(0),
      code: 0,
      gasUsed: 0,
      gasWanted: 0,
      fee: [],
      messages: [],
      events: input.events ?? [],
      signerAddresses: input.signerAddresses ?? [],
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

  function event(type: string, attributes: Record<string, string>): DecodedEvent {
    return { type, attributes };
  }

  function readable(rows: DerivedAccountTx[]) {
    return rows.map(row => ({ ...row, roles: decodeRoles(row.roles) }));
  }
});
