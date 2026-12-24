import { describe, expect, it } from "vitest";

import { deriveValidatorPowerDays, parseValidatorPowers } from "@src/staking/validator-power";

const PUBKEY = "7AaTbVWTaspcBBsJHHoxGx8wZb0rZbYL4l7QkQT+uPM=";
const HEX_ADDRESS = "B1852D17FA66B5382A8F770725CC5B228B357750";

describe(parseValidatorPowers.name, () => {
  it("reads the new power of each validator, and none for one that left the active set", () => {
    const pub_key = { Sum: { value: { ed25519: PUBKEY } } };

    expect(parseValidatorPowers([{ pub_key, power: "9994017" }, { pub_key }])).toEqual([
      { hexAddress: HEX_ADDRESS, power: 9994017 },
      { hexAddress: HEX_ADDRESS, power: 0 }
    ]);
  });

  it("reads nothing from a block without updates", () => {
    expect([parseValidatorPowers(null), parseValidatorPowers(undefined)]).toEqual([[], []]);
  });
});

describe(deriveValidatorPowerDays.name, () => {
  it("keeps the last power of each validator per UTC day", () => {
    const blocks = [
      { height: 10, datetime: new Date("2026-12-01T23:59:50Z"), validatorPowers: [powerOf("AA", 5), powerOf("BB", 7)] },
      { height: 11, datetime: new Date("2026-12-01T23:59:56Z"), validatorPowers: [powerOf("AA", 6)] },
      { height: 12, datetime: new Date("2026-12-02T00:00:02Z"), validatorPowers: [powerOf("AA", 4)] }
    ];

    expect(deriveValidatorPowerDays(blocks)).toEqual([
      { hexAddress: "AA", day: "2026-12-01", power: 6, height: 11 },
      { hexAddress: "BB", day: "2026-12-01", power: 7, height: 10 },
      { hexAddress: "AA", day: "2026-12-02", power: 4, height: 12 }
    ]);
  });

  function powerOf(hexAddress: string, power: number) {
    return { hexAddress, power };
  }
});
