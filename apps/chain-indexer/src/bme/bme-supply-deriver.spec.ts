import { describe, expect, it } from "vitest";

import { BME_MODULE_ADDRESS, IBC_USDC_DENOMS } from "@src/bme/act-migration-deriver";
import type { BmeChange, BmeCoinPrice } from "@src/bme/bme-deriver";
import type { BmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import { deriveBmeSupplyDelta } from "@src/bme/bme-supply-deriver";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";

const OTHER_ADDRESS = "akash1other";

describe(deriveBmeSupplyDelta.name, () => {
  it("derives nothing for a block without supply movements", () => {
    const changes: BmeChange[] = [
      { kind: "mintStatusChange", previousStatus: "mint_status_healthy", newStatus: "mint_status_warning", collateralRatio: "1.75", txIndex: null, ordinal: 0 }
    ];

    expect(deriveBmeSupplyDelta(block({ blockEvents: [{ type: "transfer", attributes: { recipient: OTHER_ADDRESS, amount: "5uakt" } }] }), changes)).toBeNull();
  });

  it("counts a mint record's accrued remint credit as uakt burned and its uact as minted", () => {
    const delta = deriveBmeSupplyDelta(block({}), [
      executed({ burned: coin("uakt", "1000"), minted: coin("uact", "1150"), remintCreditAccrued: coin("uakt", "990") })
    ]);

    expect(delta).toEqual(supplyDelta({ uaktBurnedForUact: 990n, uactMinted: 1150n }));
  });

  it("counts a burn record's uact as burned and its issued remint credit as uakt reminted", () => {
    const delta = deriveBmeSupplyDelta(block({}), [
      executed({ burned: coin("uact", "500"), minted: coin("uakt", "430"), remintCreditIssued: coin("uakt", "420") })
    ]);

    expect(delta).toEqual(supplyDelta({ uactBurnedForUakt: 500n, uaktReminted: 420n }));
  });

  it("sums every executed record of the block and ignores the other kinds", () => {
    const delta = deriveBmeSupplyDelta(block({ height: 77 }), [
      executed({ minted: coin("uact", "10"), remintCreditAccrued: coin("uakt", "9") }),
      {
        kind: "ledgerRecordCanceled",
        id: { denom: "uakt", toDenom: "uact", source: "bme", recordHeight: 1, sequence: 9 },
        cancelReason: "expired",
        owner: OTHER_ADDRESS,
        to: OTHER_ADDRESS,
        coinsToBurn: { denom: "uakt", amount: "1000" },
        denomToMint: "uact",
        txIndex: null,
        ordinal: 1
      },
      executed({ minted: coin("uact", "5"), remintCreditAccrued: coin("uakt", "4") }),
      executed({ burned: coin("uact", "3"), remintCreditIssued: coin("uakt", "2") }),
      executed({ burned: coin("uact", "30"), remintCreditIssued: coin("uakt", "20") })
    ]);

    expect(delta).toEqual(supplyDelta({ height: 77, uaktBurnedForUact: 13n, uactMinted: 15n, uactBurnedForUakt: 33n, uaktReminted: 22n }));
  });

  it("derives a delta for a record that moves a single counter", () => {
    expect(deriveBmeSupplyDelta(block({}), [executed({ remintCreditAccrued: coin("uakt", "1") })])).toEqual(supplyDelta({ uaktBurnedForUact: 1n }));
    expect(deriveBmeSupplyDelta(block({}), [executed({ minted: coin("uact", "1") })])).toEqual(supplyDelta({ uactMinted: 1n }));
    expect(deriveBmeSupplyDelta(block({}), [executed({ burned: coin("uact", "1") })])).toEqual(supplyDelta({ uactBurnedForUakt: 1n }));
    expect(deriveBmeSupplyDelta(block({}), [executed({ remintCreditIssued: coin("uakt", "1") })])).toEqual(supplyDelta({ uaktReminted: 1n }));
  });

  it("does not count a minted or burned coin of another denom", () => {
    expect(deriveBmeSupplyDelta(block({}), [executed({ burned: coin("uakt", "1000"), minted: coin("uakt", "430") })])).toBeNull();
  });

  it("reports the vault balance the chain announced, keeping the last one of the block", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          vaultFunded('{"denom":"uakt","amount":"300000000000"}'),
          vaultFunded('{"denom":"uakt","amount":"300000000007"}'),
          vaultFunded('{"denom":"uact","amount":"5"}'),
          vaultFunded('{"denom":"uakt","amount":"1.5"}'),
          vaultFunded("not json"),
          { type: "akash.bme.v1.EventVaultFunded", attributes: {} }
        ]
      }),
      []
    );

    expect(delta).toEqual(supplyDelta({ vaultUaktReported: 300000000007n }));
  });

  it("reports a vault balance of zero", () => {
    expect(deriveBmeSupplyDelta(block({ blockEvents: [vaultFunded('{"denom":"uakt","amount":"0"}')] }), [])).toEqual(supplyDelta({ vaultUaktReported: 0n }));
  });

  it("adds the block-level uakt transfers into the vault", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          transferTo(BME_MODULE_ADDRESS, "300uakt"),
          transferTo(BME_MODULE_ADDRESS, "7uakt"),
          transferTo(OTHER_ADDRESS, "1000uakt"),
          transferTo(BME_MODULE_ADDRESS, "50uact"),
          transferTo(BME_MODULE_ADDRESS, "5uakt,3uact"),
          { type: "coin_received", attributes: { receiver: BME_MODULE_ADDRESS, recipient: BME_MODULE_ADDRESS, amount: "9uakt" } }
        ]
      }),
      []
    );

    expect(delta).toEqual(supplyDelta({ vaultUaktFunded: 307n }));
  });

  it("ignores a transfer into the vault that sits in a transaction", () => {
    expect(deriveBmeSupplyDelta(block({ txEvents: [transferTo(BME_MODULE_ADDRESS, "300uakt")] }), [])).toBeNull();
  });

  it("counts a uakt burn followed by a uact mint as a conversion that drains what the vault just received", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          transferTo(BME_MODULE_ADDRESS, "9034806372uakt"),
          burnBy(BME_MODULE_ADDRESS, "9034806372uakt"),
          mintBy(BME_MODULE_ADDRESS, "5658593148uact")
        ]
      }),
      []
    );

    expect(delta).toEqual(supplyDelta({ uactMinted: 5658593148n }));
  });

  it("counts an axlUSDC burn followed by a uact mint as a conversion that leaves the vault balance alone", () => {
    const delta = deriveBmeSupplyDelta(
      block({ blockEvents: [burnBy(BME_MODULE_ADDRESS, `19242170${IBC_USDC_DENOMS[0]}`), mintBy(BME_MODULE_ADDRESS, "19242170uact")] }),
      []
    );

    expect(delta).toEqual(supplyDelta({ uactMinted: 19242170n }));
  });

  it("adds a conversion's mint on top of the block's ledger records", () => {
    const delta = deriveBmeSupplyDelta(block({ blockEvents: [burnBy(BME_MODULE_ADDRESS, "40uakt"), mintBy(BME_MODULE_ADDRESS, "25uact")] }), [
      executed({ minted: coin("uact", "10"), remintCreditAccrued: coin("uakt", "9") })
    ]);

    expect(delta).toEqual(supplyDelta({ uaktBurnedForUact: 9n, uactMinted: 35n, vaultUaktFunded: -40n }));
  });

  it("does not count a uact mint without a conversion burn before it", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          mintBy(BME_MODULE_ADDRESS, "25uact"),
          burnBy(OTHER_ADDRESS, "40uakt"),
          mintBy(BME_MODULE_ADDRESS, "26uact"),
          burnBy(BME_MODULE_ADDRESS, "40uact"),
          mintBy(BME_MODULE_ADDRESS, "27uact")
        ]
      }),
      []
    );

    expect(delta).toBeNull();
  });

  it("closes a conversion on the module's next mint, whatever it mints", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          burnBy(BME_MODULE_ADDRESS, "40uakt"),
          mintBy(OTHER_ADDRESS, "1uact"),
          mintBy(BME_MODULE_ADDRESS, "8uakt"),
          mintBy(BME_MODULE_ADDRESS, "25uact"),
          burnBy(BME_MODULE_ADDRESS, "60uakt"),
          mintBy(BME_MODULE_ADDRESS, "33uact"),
          mintBy(BME_MODULE_ADDRESS, "34uact")
        ]
      }),
      []
    );

    expect(delta).toEqual(supplyDelta({ uactMinted: 33n, vaultUaktFunded: -60n }));
  });

  it("uses the latest conversion burn when two precede the mint", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          burnBy(BME_MODULE_ADDRESS, "40uakt"),
          burnBy(BME_MODULE_ADDRESS, `7${IBC_USDC_DENOMS[0]}`),
          burnBy(BME_MODULE_ADDRESS, "3uact"),
          mintBy(BME_MODULE_ADDRESS, "25uact")
        ]
      }),
      []
    );

    expect(delta).toEqual(supplyDelta({ uactMinted: 25n }));
  });

  it("ignores a bank event without an amount", () => {
    const delta = deriveBmeSupplyDelta(
      block({
        blockEvents: [
          { type: "transfer", attributes: { recipient: BME_MODULE_ADDRESS } },
          { type: "burn", attributes: { burner: BME_MODULE_ADDRESS } },
          mintBy(BME_MODULE_ADDRESS, "25uact")
        ]
      }),
      []
    );

    expect(delta).toBeNull();
  });

  function supplyDelta(overrides: Partial<BmeSupplyDelta>): BmeSupplyDelta {
    return {
      height: 100,
      uaktBurnedForUact: 0n,
      uactMinted: 0n,
      uactBurnedForUakt: 0n,
      uaktReminted: 0n,
      vaultUaktFunded: 0n,
      vaultUaktReported: null,
      ...overrides
    };
  }

  function coin(denom: string, amount: string): BmeCoinPrice {
    return { denom, amount, price: "1.000000000000000000" };
  }

  function executed(input: { burned?: BmeCoinPrice; minted?: BmeCoinPrice; remintCreditIssued?: BmeCoinPrice; remintCreditAccrued?: BmeCoinPrice }): BmeChange {
    return {
      kind: "ledgerRecordExecuted",
      id: { denom: "uakt", toDenom: "uact", source: "bme", recordHeight: 1, sequence: 1 },
      burnedFrom: OTHER_ADDRESS,
      mintedTo: OTHER_ADDRESS,
      burned: input.burned ?? null,
      minted: input.minted ?? null,
      spread: null,
      remintCreditIssued: input.remintCreditIssued ?? null,
      remintCreditAccrued: input.remintCreditAccrued ?? null,
      txIndex: null,
      ordinal: 0
    };
  }

  function vaultFunded(newVaultBalance: string): DecodedEvent {
    return { type: "akash.bme.v1.EventVaultFunded", attributes: { new_vault_balance: newVaultBalance } };
  }

  function transferTo(recipient: string, amount: string): DecodedEvent {
    return { type: "transfer", attributes: { recipient, sender: OTHER_ADDRESS, amount } };
  }

  function burnBy(burner: string, amount: string): DecodedEvent {
    return { type: "burn", attributes: { burner, amount } };
  }

  function mintBy(minter: string, amount: string): DecodedEvent {
    return { type: "coinbase", attributes: { minter, amount } };
  }

  function block(input: { height?: number; blockEvents?: DecodedEvent[]; txEvents?: DecodedEvent[] }): DecodedBlock {
    return {
      height: input.height ?? 100,
      datetime: new Date("2026-08-13T00:00:00Z"),
      hash: Buffer.alloc(0),
      parentHash: null,
      proposerAddress: "P",
      transactions: input.txEvents
        ? [
            {
              index: 0,
              hash: Buffer.alloc(0),
              code: 0,
              gasUsed: 0,
              gasWanted: 0,
              fee: [],
              feePayer: null,
              feeGranter: null,
              memo: null,
              timeoutHeight: null,
              signers: [],
              codespace: null,
              errorLog: null,
              messages: [],
              events: input.txEvents,
              explorerEvents: [],
              signerAddresses: []
            }
          ]
        : [],
      blockEvents: input.blockEvents ?? [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: null
    };
  }
});
