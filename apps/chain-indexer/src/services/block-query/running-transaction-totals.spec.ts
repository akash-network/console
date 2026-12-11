import { describe, expect, it } from "vitest";

import { withRunningTransactionTotals } from "@src/services/block-query/running-transaction-totals";

describe(withRunningTransactionTotals.name, () => {
  it("gives the newest block the total it was handed and each older block that total less the newer blocks' transactions", () => {
    const blocks = [
      { height: 12, transactionCount: 3 },
      { height: 11, transactionCount: 0 },
      { height: 10, transactionCount: 5 }
    ];

    expect(withRunningTransactionTotals(blocks, 100)).toEqual([
      { height: 12, transactionCount: 3, totalTransactionCount: 100 },
      { height: 11, transactionCount: 0, totalTransactionCount: 97 },
      { height: 10, transactionCount: 5, totalTransactionCount: 97 }
    ]);
  });

  it("returns no blocks when it is given none", () => {
    expect(withRunningTransactionTotals([], 100)).toEqual([]);
  });
});
