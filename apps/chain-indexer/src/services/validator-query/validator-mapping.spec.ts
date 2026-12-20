import { describe, expect, it } from "vitest";

import type { ValidatorRow } from "@src/services/validator-query/validator-mapping";
import { toValidator } from "@src/services/validator-query/validator-mapping";

describe(toValidator.name, () => {
  it("maps a validator row with its bech32 consensus address, avatar and commission", () => {
    const row = buildRow({});

    expect(toValidator(row, 4000)).toEqual({
      operatorAddress: "akashvaloper1alpha",
      accountAddress: "akash1alpha",
      consensusAddress: "akashvalcons1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5vgurrd",
      hexAddress: "0102030405060708090A0B0C0D0E0F1011121314",
      moniker: "Alpha",
      identity: "ABCD",
      website: "https://alpha.example",
      avatarUrl: "https://keybase.example/alpha.jpg",
      status: "bonded",
      jailed: false,
      tokens: "1000",
      votingPowerShare: 0.25,
      delegatorShares: "1000.000000000000000000",
      commission: { rate: "0.050000000000000000", maxRate: "0.200000000000000000", maxChangeRate: "0.010000000000000000" }
    });
  });

  it("accepts a lowercase hex consensus address and serves none for a missing or malformed one", () => {
    expect(toValidator(buildRow({ hexAddress: "0102030405060708090a0b0c0d0e0f1011121314" }), 1).consensusAddress).toBe(
      "akashvalcons1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5vgurrd"
    );
    expect(toValidator(buildRow({ hexAddress: null }), 1).consensusAddress).toBeNull();
    expect(toValidator(buildRow({ hexAddress: "PROPOSER" }), 1).consensusAddress).toBeNull();
    expect(toValidator(buildRow({ hexAddress: "0102030405060708090A0B0C0D0E0F101112131415" }), 1).consensusAddress).toBeNull();
  });

  it("serves no voting power share for a validator that is not bonded, has no tokens, or when nothing is bonded", () => {
    expect(toValidator(buildRow({ status: "unbonding" }), 4000).votingPowerShare).toBeNull();
    expect(toValidator(buildRow({ status: null }), 4000).votingPowerShare).toBeNull();
    expect(toValidator(buildRow({ tokens: null }), 4000).votingPowerShare).toBeNull();
    expect(toValidator(buildRow({}), 0).votingPowerShare).toBeNull();
    expect(toValidator(buildRow({}), 1000).votingPowerShare).toBe(1);
  });

  function buildRow(overrides: Partial<ValidatorRow>): ValidatorRow {
    return {
      operatorAddress: "akashvaloper1alpha",
      accountAddress: "akash1alpha",
      hexAddress: "0102030405060708090A0B0C0D0E0F1011121314",
      moniker: "Alpha",
      identity: "ABCD",
      website: "https://alpha.example",
      details: "details",
      securityContact: "security@alpha.example",
      commissionRate: "0.050000000000000000",
      commissionMaxRate: "0.200000000000000000",
      commissionMaxChangeRate: "0.010000000000000000",
      minSelfDelegation: "1",
      jailed: false,
      status: "bonded",
      tokens: "1000",
      delegatorShares: "1000.000000000000000000",
      unbondingHeight: null,
      unbondingTime: null,
      keybaseUsername: "alpha",
      keybaseAvatarUrl: "https://keybase.example/alpha.jpg",
      ...overrides
    };
  }
});
