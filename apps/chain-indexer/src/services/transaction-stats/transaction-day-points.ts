import type { TransactionHistory } from "@src/http-schemas/transaction-stats.schema";
import { addDays, listShownDays } from "@src/lib/shown-days/shown-days";

type TransactionPoint = TransactionHistory["points"][number];
export type TransactionDay = Omit<TransactionPoint, "dayCount">;

/** `counted` is in day order. A point adds up the days since the one before it, and a stretch in which the chain made no block gives none. */
export function toTransactionDayPoints(counted: TransactionDay[], days: number): TransactionPoint[] {
  if (counted.length === 0) return [];

  const last = counted[counted.length - 1].day;
  const requested = addDays(last, 1 - days);
  const first = requested > counted[0].day ? requested : counted[0].day;
  let previousDay = addDays(first, -1);

  return listShownDays(first, last).flatMap(day => {
    const covered = counted.filter(other => other.day > previousDay && other.day <= day);
    previousDay = day;
    return covered.length > 0 ? [addUp(day, covered)] : [];
  });
}

function addUp(day: string, covered: TransactionDay[]): TransactionPoint {
  const total = (valueOf: (counted: TransactionDay) => number) => covered.reduce((sum, counted) => sum + valueOf(counted), 0);

  return {
    day,
    dayCount: covered.length,
    transactionCount: total(({ transactionCount }) => transactionCount),
    failedCount: total(({ failedCount }) => failedCount),
    gasUsed: total(({ gasUsed }) => gasUsed),
    gasWanted: total(({ gasWanted }) => gasWanted),
    fees: addUpCoins(covered.flatMap(({ fees }) => fees))
  };
}

function addUpCoins(coins: TransactionDay["fees"]): TransactionDay["fees"] {
  const amounts = new Map<string, bigint>();
  for (const { denom, amount } of coins) {
    amounts.set(denom, (amounts.get(denom) ?? 0n) + BigInt(amount));
  }
  return Array.from(amounts, ([denom, amount]) => ({ denom, amount: amount.toString() })).sort((a, b) => (a.denom < b.denom ? -1 : 1));
}
