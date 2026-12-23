import { coinSymbol } from "@/lib/coins/coins";
import type { BalanceChange, BalanceChangeDirection, BalanceChangeReason } from "@/services/explorer-api/explorer-api.service";

export interface ActivityFilters {
  denom?: string;
  reason?: BalanceChangeReason;
  direction?: BalanceChangeDirection;
  /** The first and last day to show, as the date inputs give them. */
  firstDay?: string;
  lastDay?: string;
}

type ActivityPage = { changes: BalanceChange[]; nextCursor: string | null };

export const REASON_LABELS: Record<BalanceChangeReason, string> = {
  transfer: "Transfer",
  fee: "Transaction fee",
  reward: "Staking reward",
  commission: "Validator commission",
  staking: "Stake",
  escrow: "Deployment escrow",
  bme: "AKT and ACT exchange",
  ibc: "Transfer with another chain",
  gov: "Proposal deposit",
  slash: "Slashed",
  mint: "Minted",
  burn: "Burned",
  genesis: "Balance at genesis",
  unrecorded_history: "Before records began"
};

export const MAX_EXPORTED_CHANGES = 10_000;
/** Filters that match little make short pages, so the number of requests needs its own end. */
const MAX_EXPORT_REQUESTS = 40;

const DAY_MS = 86_400_000;
/** A date input also accepts years of six digits, which `Date` parses differently or not at all. */
const MAX_DAY = "9999-12-30";
const SYMBOL_DECIMALS = 6;
const CSV_HEADER = ["Time (UTC)", "Block", "Transaction", "Type", "Amount", "Token", "Balance after", "Other account"];

/** The API's window ends before its last instant, so the last day runs up to the next midnight. */
export function toActivityQuery({ denom, reason, direction, firstDay, lastDay }: ActivityFilters) {
  return {
    denom,
    reason,
    direction,
    from: firstDay && new Date(toParsableDay(firstDay)).toISOString(),
    to: lastDay && new Date(Date.parse(toParsableDay(lastDay)) + DAY_MS).toISOString()
  };
}

function toParsableDay(day: string) {
  return day.length > MAX_DAY.length ? MAX_DAY : day;
}

/** Reads page after page until the activity ends or the file is full, and tells which of the two it was. */
export async function collectActivity(readPage: (before: string | undefined) => Promise<ActivityPage>): Promise<{ changes: BalanceChange[]; isCut: boolean }> {
  const changes: BalanceChange[] = [];
  let before: string | undefined;

  for (let requests = 0; requests < MAX_EXPORT_REQUESTS && changes.length < MAX_EXPORTED_CHANGES; requests++) {
    const page = await readPage(before);
    changes.push(...page.changes);
    if (page.nextCursor === null) return { changes, isCut: false };
    before = page.nextCursor;
  }

  return { changes: changes.slice(0, MAX_EXPORTED_CHANGES), isCut: true };
}

export function toActivityCsv(changes: BalanceChange[]): string {
  const rows = changes.map(({ datetime, height, txHash, reason, amount, denom, balanceAfter, counterparty }) => [
    datetime ?? "",
    String(height),
    txHash ?? "",
    REASON_LABELS[reason],
    toExactAmount(amount, denom),
    coinSymbol(denom) ?? denom,
    toExactAmount(balanceAfter, denom),
    counterparty ?? ""
  ]);

  return [CSV_HEADER, ...rows].map(row => row.join(",")).join("\n") + "\n";
}

/** Shifts the decimal point as text, because a number would round a large balance. */
function toExactAmount(amount: string, denom: string): string {
  if (!coinSymbol(denom)) return amount;

  const isNegative = amount.startsWith("-");
  const digits = (isNegative ? amount.slice(1) : amount).padStart(SYMBOL_DECIMALS + 1, "0");
  const fraction = digits.slice(-SYMBOL_DECIMALS).replace(/0+$/, "");

  return `${isNegative ? "-" : ""}${digits.slice(0, -SYMBOL_DECIMALS)}${fraction && `.${fraction}`}`;
}
