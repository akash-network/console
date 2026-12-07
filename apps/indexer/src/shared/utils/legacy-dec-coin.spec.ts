import { Coin, DecCoin } from "@akashnetwork/akash-api/cosmos/base/v1beta1";
import { describe, expect, it } from "bun:test";

import { installExactLegacyDecCoinCodec, legacyDecFromAtomics, legacyDecToAtomics } from "./legacy-dec-coin";

describe(legacyDecFromAtomics.name, () => {
  it.each([
    ["82908000000000000", "0.082908"],
    ["10000", "0.00000000000001"],
    ["1", "0.000000000000000001"],
    ["1000000000000000000", "1"],
    ["127059438000000000000", "127.059438"],
    ["7630721420338173500", "7.6307214203381735"],
    ["123456789012345678901234567890", "123456789012.34567890123456789"],
    ["0", "0"],
    ["-1500000000000000000", "-1.5"],
    ["-82908000000000000", "-0.082908"]
  ])("formats %s atomics as %s", (atomics, decimal) => {
    expect(legacyDecFromAtomics(atomics)).toBe(decimal);
  });

  it("keeps an absent amount empty", () => {
    expect(legacyDecFromAtomics("")).toBe("");
  });

  it("throws on atomics that are not an integer", () => {
    expect(() => legacyDecFromAtomics("1.5")).toThrow(SyntaxError);
  });
});

describe(legacyDecToAtomics.name, () => {
  it.each([
    ["0.082908", "82908000000000000"],
    ["0.00000000000001", "10000"],
    ["0.000000000000000001", "1"],
    ["1", "1000000000000000000"],
    ["127.059438", "127059438000000000000"],
    ["123456789012.34567890123456789", "123456789012345678901234567890"],
    ["0.082908000000000000", "82908000000000000"],
    ["0", "0"],
    ["-1.5", "-1500000000000000000"],
    ["-0.082908", "-82908000000000000"]
  ])("converts %s to %s atomics", (decimal, atomics) => {
    expect(legacyDecToAtomics(decimal)).toBe(atomics);
  });

  it("keeps an absent amount empty", () => {
    expect(legacyDecToAtomics("")).toBe("");
  });

  it("refuses more than 18 decimal places instead of shifting the value", () => {
    expect(() => legacyDecToAtomics("0.0829079999999999956")).toThrow("DecCoin amount 0.0829079999999999956 has more than 18 decimal places");
  });

  it("accepts exactly 18 decimal places", () => {
    expect(legacyDecToAtomics("0.000000000000000123")).toBe("123");
  });
});

describe(installExactLegacyDecCoinCodec.name, () => {
  it("decodes the on-chain atomics as an exact decimal", () => {
    installExactLegacyDecCoinCodec();
    const encoded = Coin.encode({ $type: Coin.$type, denom: "uakt", amount: "82908000000000000" }).finish();

    expect(DecCoin.decode(encoded)).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount: "0.082908" });
  });

  it("stops at the given length so a nested coin leaves the parent's fields alone", () => {
    installExactLegacyDecCoinCodec();
    const encoded = Coin.encode({ $type: Coin.$type, denom: "uakt", amount: "10000" }).finish();
    const followedByAnotherDenom = new Uint8Array([...encoded, ...Coin.encode({ $type: Coin.$type, denom: "uact", amount: "" }).finish()]);

    expect(DecCoin.decode(followedByAnotherDenom, encoded.length)).toEqual({ $type: "cosmos.base.v1beta1.DecCoin", denom: "uakt", amount: "0.00000000000001" });
  });

  it("encodes the decimal back to the on-chain atomics", () => {
    installExactLegacyDecCoinCodec();

    const encoded = DecCoin.encode({ $type: DecCoin.$type, denom: "uakt", amount: "0.082908" }).finish();

    expect(Coin.decode(encoded)).toEqual({ $type: "cosmos.base.v1beta1.Coin", denom: "uakt", amount: "82908000000000000" });
  });

  it("writes into the writer it is given", () => {
    installExactLegacyDecCoinCodec();
    const writer = Coin.encode({ $type: Coin.$type, denom: "first", amount: "1" });

    DecCoin.encode({ $type: DecCoin.$type, denom: "uakt", amount: "1" }, writer);

    expect(Buffer.from(writer.finish())).toEqual(
      Buffer.concat([
        Coin.encode({ $type: Coin.$type, denom: "first", amount: "1" }).finish(),
        Coin.encode({ $type: Coin.$type, denom: "uakt", amount: "1000000000000000000" }).finish()
      ])
    );
  });
});
