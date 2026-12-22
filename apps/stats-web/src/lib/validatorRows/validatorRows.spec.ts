import { describe, expect, it } from "vitest";

import type { ValidatorRow } from "./validatorRows";
import { averageValidatorRows, countValidatorsToHalt, searchValidatorRows, sortValidatorRows, toValidatorRows } from "./validatorRows";

import type { Validator } from "@/services/explorer-api/explorer-api.service";

describe(toValidatorRows.name, () => {
  it("adds up the shares and takes the commission off the staking reward", () => {
    const rows = toValidatorRows(
      [
        validatorOf({ moniker: "Aurora", votingPowerShare: 0.5, tokens: "500", commission: { rate: "0.05", maxRate: null, maxChangeRate: null } }),
        validatorOf({ moniker: " Borealis ", votingPowerShare: 0.25 })
      ],
      0.1
    );

    expect(rows[0]).toEqual({
      rank: 1,
      operatorAddress: "akashvaloper1a",
      moniker: "Aurora",
      isActive: true,
      isJailed: false,
      votingPowerUakt: 500,
      votingPowerShare: 0.5,
      cumulativeShare: 0.5,
      commission: 0.05,
      apr: 0.095,
      votesCast: 3,
      votesPossible: 4,
      voteShare: 0.75,
      missedBlocks: 2,
      uptime: 0.98
    });
    expect(rows[1]).toMatchObject({ rank: 2, moniker: "Borealis", cumulativeShare: 0.75 });
  });

  it("falls back to what is known about a validator with little on record", () => {
    const [row] = toValidatorRows(
      [
        validatorOf({
          moniker: null,
          status: null,
          jailed: true,
          tokens: null,
          votingPowerShare: null,
          commission: { rate: null, maxRate: null, maxChangeRate: null },
          uptime: { window: 100, fromHeight: null, toHeight: null, signed: 0, missed: 0, ratio: null },
          votingRecord: { createdTime: null, possible: 0, cast: 0 }
        })
      ],
      0.1
    );

    expect(row).toMatchObject({ moniker: "akashvaloper1a", isActive: false, isJailed: true, votingPowerUakt: 0, commission: 0, voteShare: 0 });
    expect([row.apr, row.uptime]).toEqual([undefined, undefined]);
  });

  it("knows no reward while the network's own is not known", () => {
    expect(toValidatorRows([validatorOf({})], undefined)[0].apr).toBeUndefined();
  });

  function validatorOf(input: Partial<Validator>): Validator {
    return {
      operatorAddress: "akashvaloper1a",
      accountAddress: null,
      consensusAddress: null,
      hexAddress: null,
      moniker: "Aurora",
      identity: null,
      website: null,
      avatarUrl: null,
      status: "bonded",
      jailed: false,
      tokens: "1",
      votingPowerShare: 0.1,
      delegatorShares: null,
      commission: { rate: "0", maxRate: null, maxChangeRate: null },
      uptime: { window: 100, fromHeight: 1, toHeight: 100, signed: 98, missed: 2, ratio: 0.98 },
      votingRecord: { createdTime: null, possible: 4, cast: 3 },
      ...input
    };
  }
});

describe(searchValidatorRows.name, () => {
  it("finds a validator by part of its name or by its whole address", () => {
    const rows = [
      rowOf({ moniker: "Aurora Validators", operatorAddress: "akashvaloper1a" }),
      rowOf({ moniker: "Borealis", operatorAddress: "akashvaloper1b" })
    ];

    expect(searchValidatorRows(rows, " AURORA ")).toEqual([rows[0]]);
    expect(searchValidatorRows(rows, "akashvaloper1b")).toEqual([rows[1]]);
    expect(searchValidatorRows(rows, "akashvaloper1")).toEqual([]);
    expect(searchValidatorRows(rows, "")).toEqual(rows);
  });
});

describe(sortValidatorRows.name, () => {
  const rows = [rowOf({ moniker: "b", apr: 0.2 }), rowOf({ moniker: "c", apr: undefined }), rowOf({ moniker: "a", apr: 0.1 })];

  it.each([
    [{ key: "moniker", isDescending: false }, ["a", "b", "c"]],
    [{ key: "moniker", isDescending: true }, ["c", "b", "a"]],
    [{ key: "apr", isDescending: false }, ["a", "b", "c"]],
    [{ key: "apr", isDescending: true }, ["b", "a", "c"]]
  ] as const)("sorts by %j", (sort, expected) => {
    expect(sortValidatorRows(rows, sort).map(({ moniker }) => moniker)).toEqual(expected);
  });

  it("keeps the validators without a value in the order they came in", () => {
    const names = ["d", "b", "e", "a", "c"];
    const unknown = names.map(moniker => rowOf({ moniker, uptime: undefined }));

    expect(
      sortValidatorRows([...unknown, rowOf({ moniker: "known", uptime: 1 })], { key: "uptime", isDescending: true }).map(({ moniker }) => moniker)
    ).toEqual(["known", ...names]);
  });

  it("leaves the given rows in their order", () => {
    sortValidatorRows(rows, { key: "moniker", isDescending: false });

    expect(rows.map(({ moniker }) => moniker)).toEqual(["b", "c", "a"]);
  });
});

describe(averageValidatorRows.name, () => {
  it("averages each figure over the validators it is known for", () => {
    const averages = averageValidatorRows([
      rowOf({ commission: 0.1, apr: 0.04, voteShare: 0.5, votesPossible: 10, uptime: 1 }),
      rowOf({ commission: 0.3, apr: 0.02, voteShare: 1, votesPossible: 1, uptime: 0.5 }),
      rowOf({ commission: 0.2, apr: undefined, voteShare: 0, votesPossible: 0, uptime: undefined })
    ]);

    expect(averages.commission).toBeCloseTo(0.2);
    expect(averages.apr).toBeCloseTo(0.03);
    expect(averages.voteShare).toBe(0.75);
    expect(averages.uptime).toBe(0.75);
  });

  it("knows no average without validators", () => {
    expect(averageValidatorRows([])).toEqual({ commission: undefined, apr: undefined, voteShare: undefined, uptime: undefined });
  });
});

describe(countValidatorsToHalt.name, () => {
  it("counts the largest validators that together hold more than a third", () => {
    expect(countValidatorsToHalt([0.2, 1 / 3, 0.4].map(cumulativeShare => rowOf({ cumulativeShare })))).toBe(3);
    expect(countValidatorsToHalt([rowOf({ cumulativeShare: 0.5 })])).toBe(1);
    expect(countValidatorsToHalt([])).toBeUndefined();
  });
});

function rowOf(input: Partial<ValidatorRow>): ValidatorRow {
  return {
    rank: 1,
    operatorAddress: "akashvaloper1a",
    moniker: "Aurora",
    isActive: true,
    isJailed: false,
    votingPowerUakt: 1,
    votingPowerShare: 0.1,
    cumulativeShare: 0.1,
    commission: 0,
    apr: 0,
    votesCast: 0,
    votesPossible: 0,
    voteShare: 0,
    missedBlocks: 0,
    uptime: 1,
    ...input
  };
}
