import { toBase64 } from "@cosmjs/encoding";
import { BaseAccount, ModuleAccount } from "cosmjs-types/cosmos/auth/v1beta1/auth";
import { QueryAccountResponse } from "cosmjs-types/cosmos/auth/v1beta1/query";
import { ContinuousVestingAccount, DelayedVestingAccount, PeriodicVestingAccount, PermanentLockedAccount } from "cosmjs-types/cosmos/vesting/v1beta1/vesting";
import { describe, expect, it } from "vitest";

import { decodeAccount } from "@src/services/chain-holdings/chain-account";

const START = "2026-01-01T00:00:00.000Z";
const END = "2026-01-01T00:16:40.000Z";
const DURING = new Date("2026-01-01T00:05:00.900Z");
const AFTER = new Date(END);

const ORIGINAL = [
  { denom: "uakt", amount: "1000" },
  { denom: "uact", amount: "5" }
];

describe(decodeAccount.name, () => {
  it("finds no account in an empty answer", () => {
    expect(decodeAccount(null, DURING)).toBeNull();
    expect(decodeAccount(toBase64(QueryAccountResponse.encode({}).finish()), DURING)).toBeNull();
  });

  it("reads a plain account", () => {
    const value = answer(BaseAccount.typeUrl, BaseAccount.encode(BaseAccount.fromPartial({ address: "akash1a" })).finish());

    expect(decodeAccount(value, DURING)).toEqual({ type: "base", moduleName: null, vesting: null });
  });

  it("names the module that owns an account", () => {
    const value = answer(ModuleAccount.typeUrl, ModuleAccount.encode(ModuleAccount.fromPartial({ name: "bonded_tokens_pool" })).finish());

    expect(decodeAccount(value, DURING)).toEqual({ type: "module", moduleName: "bonded_tokens_pool", vesting: null });
  });

  it("does not guess at an account type it does not know", () => {
    expect(decodeAccount(answer("/ibc.applications.interchain_accounts.v1.InterchainAccount", new Uint8Array([1])), DURING)).toEqual({
      type: "other",
      moduleName: null,
      vesting: null
    });
  });

  it("unlocks a continuous schedule with every block, rounded as the chain rounds it", () => {
    const value = continuous();

    expect(decodeAccount(value, DURING)).toEqual({
      type: "vesting",
      moduleName: null,
      vesting: {
        kind: "continuous",
        original: ORIGINAL,
        unreleased: [
          { denom: "uakt", amount: "700" },
          { denom: "uact", amount: "3" }
        ],
        startTime: START,
        endTime: END,
        releases: []
      }
    });
  });

  it("rounds to the nearest whole amount and a tie to the even side, as the chain does", () => {
    const unreleasedOf = (amount: string) => decodeAccount(continuous([{ denom: "uakt", amount }]), DURING)?.vesting?.unreleased;

    expect(unreleasedOf("4")).toEqual([{ denom: "uakt", amount: "3" }]);
    expect(unreleasedOf("6")).toEqual([{ denom: "uakt", amount: "4" }]);
    expect(unreleasedOf("15")).toEqual([{ denom: "uakt", amount: "11" }]);
    expect(unreleasedOf("25")).toEqual([{ denom: "uakt", amount: "17" }]);
  });

  it("holds all of a continuous schedule back until it starts and nothing once it ends", () => {
    expect(decodeAccount(continuous(), new Date(START))?.vesting?.unreleased).toEqual(ORIGINAL);
    expect(decodeAccount(continuous(), new Date("2025-01-01T00:00:00Z"))?.vesting?.unreleased).toEqual(ORIGINAL);
    expect(decodeAccount(continuous(), AFTER)?.vesting?.unreleased).toEqual([]);
    expect(decodeAccount(continuous(), new Date("2027-01-01T00:00:00Z"))?.vesting?.unreleased).toEqual([]);
  });

  it("releases a delayed schedule at once when it ends", () => {
    const value = answer(
      DelayedVestingAccount.typeUrl,
      DelayedVestingAccount.encode(DelayedVestingAccount.fromPartial({ baseVestingAccount: terms() })).finish()
    );

    expect(decodeAccount(value, DURING)?.vesting).toEqual({
      kind: "delayed",
      original: ORIGINAL,
      unreleased: ORIGINAL,
      startTime: null,
      endTime: END,
      releases: [{ time: END, coins: ORIGINAL }]
    });
    expect(decodeAccount(value, AFTER)?.vesting?.unreleased).toEqual([]);
  });

  it("releases a periodic schedule on the date each period ends", () => {
    const value = answer(
      PeriodicVestingAccount.typeUrl,
      PeriodicVestingAccount.encode(
        PeriodicVestingAccount.fromPartial({
          baseVestingAccount: terms(),
          startTime: unixSeconds(START),
          vestingPeriods: [
            { length: 300n, amount: [{ denom: "uakt", amount: "400" }] },
            {
              length: 700n,
              amount: [
                { denom: "uakt", amount: "600" },
                { denom: "uact", amount: "5" }
              ]
            }
          ]
        })
      ).finish()
    );

    expect(decodeAccount(value, new Date("2026-01-01T00:05:00Z"))?.vesting).toEqual({
      kind: "periodic",
      original: ORIGINAL,
      unreleased: [
        { denom: "uakt", amount: "600" },
        { denom: "uact", amount: "5" }
      ],
      startTime: START,
      endTime: END,
      releases: [
        { time: "2026-01-01T00:05:00.000Z", coins: [{ denom: "uakt", amount: "400" }] },
        {
          time: END,
          coins: [
            { denom: "uakt", amount: "600" },
            { denom: "uact", amount: "5" }
          ]
        }
      ]
    });
    expect(decodeAccount(value, new Date("2026-01-01T00:04:59Z"))?.vesting?.unreleased).toEqual(ORIGINAL);
  });

  it("never releases a permanently locked balance", () => {
    const value = answer(
      PermanentLockedAccount.typeUrl,
      PermanentLockedAccount.encode(PermanentLockedAccount.fromPartial({ baseVestingAccount: terms() })).finish()
    );

    expect(decodeAccount(value, AFTER)?.vesting).toEqual({
      kind: "permanent",
      original: ORIGINAL,
      unreleased: ORIGINAL,
      startTime: null,
      endTime: null,
      releases: []
    });
  });

  function continuous(originalVesting = ORIGINAL) {
    return answer(
      ContinuousVestingAccount.typeUrl,
      ContinuousVestingAccount.encode(
        ContinuousVestingAccount.fromPartial({ baseVestingAccount: { ...terms(), originalVesting }, startTime: unixSeconds(START) })
      ).finish()
    );
  }

  function terms() {
    return { originalVesting: ORIGINAL, endTime: unixSeconds(END) };
  }

  function unixSeconds(time: string) {
    return BigInt(Date.parse(time) / 1000);
  }

  function answer(typeUrl: string, value: Uint8Array) {
    return toBase64(QueryAccountResponse.encode({ account: { typeUrl, value } }).finish());
  }
});
