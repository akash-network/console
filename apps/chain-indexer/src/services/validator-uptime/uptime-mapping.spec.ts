import { toBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import type { StoredBlockSignatures } from "@src/services/validator-uptime/uptime-mapping";
import { buildRecentBlocks, signatureStatusOf, toUptimeCounts, toValidatorAddressLookup, uptimeOf } from "@src/services/validator-uptime/uptime-mapping";

const HEX_ADDRESS = "B1852D17FA66B5382A8F770725CC5B228B357750";
const OTHER_HEX_ADDRESS = "356663F1CF647352E5CDA7318C682C4513931E7C";
const OPERATOR_ADDRESS = "akashvaloper1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";

describe("uptime mapping", () => {
  describe(toValidatorAddressLookup.name, () => {
    it("looks an operator address up as one", () => {
      expect(toValidatorAddressLookup(OPERATOR_ADDRESS)).toEqual({ operatorAddress: OPERATOR_ADDRESS });
    });

    it("turns a bech32 consensus address into its hex form", () => {
      expect(toValidatorAddressLookup(toBech32("akashvalcons", Buffer.from(HEX_ADDRESS, "hex")))).toEqual({ hexAddress: HEX_ADDRESS });
    });

    it.each([
      ["an invalid checksum", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"],
      ["non-zero padding", "akashvalcons1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqpwkxp7u"]
    ])("looks nothing up for a consensus address with %s", (_, address) => {
      expect(toValidatorAddressLookup(address)).toBeNull();
    });

    it("uppercases a hex consensus address", () => {
      expect(toValidatorAddressLookup(HEX_ADDRESS.toLowerCase())).toEqual({ hexAddress: HEX_ADDRESS });
    });
  });

  describe(toUptimeCounts.name, () => {
    it("divides the signed heights by every height the validator was in the set", () => {
      expect(toUptimeCounts(9_990, 10)).toEqual({ signed: 9_990, missed: 10, ratio: 0.999 });
    });

    it("reports no ratio for a validator in none of the counted sets", () => {
      expect(toUptimeCounts(0, 0)).toEqual({ signed: 0, missed: 0, ratio: null });
    });

    it("reports a zero ratio for a validator that missed every height", () => {
      expect(toUptimeCounts(0, 4)).toEqual({ signed: 0, missed: 4, ratio: 0 });
    });
  });

  describe(uptimeOf.name, () => {
    const window = { window: 10, fromHeight: 1, toHeight: 10 };
    const countsByHexAddress = new Map([[HEX_ADDRESS, toUptimeCounts(9, 1)]]);

    it("serves the window with the validator's counts", () => {
      expect(uptimeOf(window, countsByHexAddress, HEX_ADDRESS)).toEqual({ ...window, signed: 9, missed: 1, ratio: 0.9 });
    });

    it.each([
      ["a validator the window never counted", OTHER_HEX_ADDRESS],
      ["a validator without a consensus address", null]
    ])("serves zero counts for %s", (_, hexAddress) => {
      expect(uptimeOf(window, countsByHexAddress, hexAddress)).toEqual({ ...window, signed: 0, missed: 0, ratio: null });
    });
  });

  describe(signatureStatusOf.name, () => {
    const signatures = stored({ height: 10, signed: [1], nil: [2], missed: [3] });

    it.each([
      [1, "commit"],
      [2, "nil"],
      [3, "missed"],
      [4, "none"]
    ] as const)("reports validator %i as %s", (validatorId, status) => {
      expect(signatureStatusOf(signatures, validatorId)).toBe(status);
    });

    it("reports none for a height with no stored commit", () => {
      expect(signatureStatusOf(undefined, 1)).toBe("none");
    });

    it("reports none for a validator that never signed a stored commit", () => {
      expect(signatureStatusOf(signatures, null)).toBe("none");
    });
  });

  describe(buildRecentBlocks.name, () => {
    it("lists the latest heights newest first with the validator's signature and proposals", () => {
      const recentBlocks = buildRecentBlocks({
        fromHeight: 1,
        toHeight: 12,
        size: 3,
        validatorId: 1,
        hexAddress: HEX_ADDRESS,
        signatures: [stored({ height: 12, signed: [1] }), stored({ height: 11, missed: [1] }), stored({ height: 9, signed: [1] })],
        proposers: new Map([
          [12, OTHER_HEX_ADDRESS],
          [11, HEX_ADDRESS]
        ])
      });

      expect(recentBlocks).toEqual([
        { height: 12, signature: "commit", proposed: false },
        { height: 11, signature: "missed", proposed: true },
        { height: 10, signature: "none", proposed: false }
      ]);
    });

    it("stops at the oldest height of the window", () => {
      const recentBlocks = buildRecentBlocks({
        fromHeight: 11,
        toHeight: 12,
        size: 100,
        validatorId: 1,
        hexAddress: HEX_ADDRESS,
        signatures: [],
        proposers: new Map()
      });

      expect(recentBlocks.map(block => block.height)).toEqual([12, 11]);
    });
  });

  function stored(input: { height: number; signed?: number[]; nil?: number[]; missed?: number[] }): StoredBlockSignatures {
    return { height: input.height, signedValidatorIds: input.signed ?? [], nilValidatorIds: input.nil ?? [], missedValidatorIds: input.missed ?? [] };
  }
});
