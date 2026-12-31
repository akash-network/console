import type { DayWindow } from "@/lib/dayWindow/dayWindow";
import { isUsableDay, toTimeWindow } from "@/lib/dayWindow/dayWindow";

export type TransactionResult = "success" | "failed";

export interface TransactionFilters extends DayWindow {
  /** A message name, which stands for every version of it. */
  type?: string;
  result?: TransactionResult;
  /** Where the page starts: the cursor that the page before it gave. */
  before?: string;
}

/** Reads the filters from a link, leaving out what the API would refuse. */
export function parseTransactionFilters(searchParams: Pick<URLSearchParams, "get">): TransactionFilters {
  const read = (name: string, isUsable: (value: string) => boolean) => {
    const value = searchParams.get(name);
    return value && isUsable(value) ? value : undefined;
  };

  return {
    type: read("type", value => /^\w{1,100}$/.test(value)),
    result: read("result", value => value === "success" || value === "failed") as TransactionResult | undefined,
    firstDay: read("from", isUsableDay),
    lastDay: read("to", isUsableDay),
    before: read("before", value => /^\d{1,15}-\d{1,9}$/.test(value))
  };
}

export function toTransactionSearchParams({ firstDay, lastDay, ...filters }: TransactionFilters) {
  return { ...filters, from: firstDay, to: lastDay };
}

export function toTransactionQuery({ firstDay, lastDay, ...filters }: TransactionFilters) {
  return { ...filters, ...toTimeWindow({ firstDay, lastDay }) };
}
