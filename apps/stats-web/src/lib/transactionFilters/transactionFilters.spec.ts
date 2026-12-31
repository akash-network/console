import { describe, expect, it } from "vitest";

import { parseTransactionFilters, toTransactionQuery, toTransactionSearchParams } from "./transactionFilters";

const FILTERS = { type: "MsgCreateBid", result: "failed", firstDay: "2026-12-01", lastDay: "2026-12-22", before: "30074277-3" } as const;

describe(parseTransactionFilters.name, () => {
  it("reads back the filters it put into a link", () => {
    expect(parseTransactionFilters(new URLSearchParams(toTransactionSearchParams(FILTERS)))).toEqual(FILTERS);
  });

  it("leaves out what a link does not have", () => {
    expect(parseTransactionFilters(new URLSearchParams())).toEqual({});
  });

  it.each([
    "type=",
    "type=Msg%20Send",
    "type=!Send",
    `type=${"x".repeat(101)}`,
    "result=pending",
    "from=yesterday",
    "to=0002-12-01",
    "before=30074277",
    "before=x1-2x"
  ])("ignores %s", query => {
    expect(parseTransactionFilters(new URLSearchParams(query))).toEqual({});
  });
});

describe(toTransactionQuery.name, () => {
  it("asks for the days as times", () => {
    expect(toTransactionQuery(FILTERS)).toEqual({
      type: "MsgCreateBid",
      result: "failed",
      before: "30074277-3",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-23T00:00:00.000Z"
    });
  });
});
