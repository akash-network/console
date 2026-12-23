import type { TokenUnits } from "@/lib/coins/coins";
import { coinSymbol } from "@/lib/coins/coins";
import type { DayWindow } from "@/lib/dayWindow/dayWindow";
import { toTimeWindow } from "@/lib/dayWindow/dayWindow";
import type { BalanceChange, BalanceChangeDirection, BalanceChangeReason } from "@/services/explorer-api/explorer-api.service";

export interface ActivityFilters extends DayWindow {
  denom?: string;
  reason?: BalanceChangeReason;
  direction?: BalanceChangeDirection;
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

const CSV_HEADER = ["Time (UTC)", "Block", "Transaction", "Type", "Amount", "Token", "Balance after", "Other account"];

export function toActivityQuery({ firstDay, lastDay, ...filters }: ActivityFilters) {
  return { ...filters, ...toTimeWindow({ firstDay, lastDay }) };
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

export function toActivityCsv(changes: BalanceChange[], units: TokenUnits): string {
  const rows = changes.map(({ datetime, height, txHash, reason, amount, denom, balanceAfter, counterparty }) => [
    datetime ?? "",
    String(height),
    txHash ?? "",
    REASON_LABELS[reason],
    toExactAmount(amount, units.get(denom)?.decimals),
    coinSymbol(denom, units) ?? denom,
    toExactAmount(balanceAfter, units.get(denom)?.decimals),
    counterparty ?? ""
  ]);

  return [CSV_HEADER, ...rows].map(row => row.join(",")).join("\n") + "\n";
}

/** Shifts the decimal point as text, because a number would round a large balance. */
function toExactAmount(amount: string, decimals = 0): string {
  if (decimals === 0) return amount;

  const isNegative = amount.startsWith("-");
  const digits = (isNegative ? amount.slice(1) : amount).padStart(decimals + 1, "0");
  const fraction = digits.slice(-decimals).replace(/0+$/, "");

  return `${isNegative ? "-" : ""}${digits.slice(0, -decimals)}${fraction && `.${fraction}`}`;
}
