import { UAKT_DENOM } from "@/config/denom.config";
import type { TransactionDaysPoint } from "@/services/explorer-api/explorer-api.service";

/** A point of a long period adds up several days, so each figure is given per day to stay comparable. */
export function dailyTransactions({ transactionCount, dayCount }: TransactionDaysPoint) {
  return transactionCount / dayCount;
}

export function dailyFees(point: TransactionDaysPoint) {
  return uaktFeesOf(point) / point.dayCount;
}

export function failedShare({ failedCount, transactionCount }: TransactionDaysPoint) {
  return transactionCount > 0 ? failedCount / transactionCount : null;
}

export function averageFee(point: TransactionDaysPoint) {
  return point.transactionCount > 0 ? uaktFeesOf(point) / point.transactionCount : null;
}

function uaktFeesOf({ fees }: TransactionDaysPoint) {
  return Number(fees.find(({ denom }) => denom === UAKT_DENOM)?.amount ?? 0);
}
