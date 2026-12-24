import { HOLDER } from "./addresses";
import { historyDays } from "./history-days";

import type { AccountDistribution, ActiveAccountsPoint, AddressName, RankedAccount } from "@/services/explorer-api/explorer-api.service";

const SUPPLY_UAKT = 300_000_000_000_000;
const RANKED_ACCOUNTS = 60;
const SNAPSHOT = { height: 30_074_277, time: "2026-12-22T18:16:23.000Z", supply: String(SUPPLY_UAKT) };

export const EXCHANGE = "akash1exchangeexchangeexchangeexchangeexch0";

const NAMES: AddressName[] = [{ address: EXCHANGE, name: "Example Exchange", kind: "exchange", source: "https://example.com/wallets" }];

const DISTRIBUTION: AccountDistribution = {
  ...SNAPSHOT,
  accounts: 1_130_042,
  groups: [
    { minimum: "0", accounts: 1_130_000, amount: "3000000000000", share: 0.01 },
    { minimum: "1000000", accounts: 40, amount: "57000000000000", share: 0.19 },
    { minimum: "1000000000000", accounts: 2, amount: "240000000000000", share: 0.8 }
  ],
  largest: [
    { accounts: 10, amount: "150000000000000", share: 0.5 },
    { accounts: 100, amount: "240000000000000", share: 0.8 },
    { accounts: 1000, amount: "270000000000000", share: 0.9 }
  ]
};

export const ACCOUNT_RESPONSES = {
  "/explorer/v1/accounts": listAccounts,
  "/explorer/v1/account-distribution": { data: DISTRIBUTION },
  "/explorer/v1/active-accounts": listActiveAccounts,
  "/explorer/v1/address-names": { data: NAMES }
};

function listAccounts(searchParams: URLSearchParams) {
  const start = Number(searchParams.get("before") ?? 0);
  const end = start + Number(searchParams.get("limit"));
  const accounts = Array.from({ length: RANKED_ACCOUNTS }, (_, index) => rankedAccountOf(index + 1));

  return { data: { ...SNAPSHOT, accounts: accounts.slice(start, end), nextCursor: accounts.length > end ? String(end) : null } };
}

function rankedAccountOf(rank: number): RankedAccount {
  const isHolder = rank === 2;
  const total = isHolder ? 60_000_000_000_000 : (100 - rank) * 1_000_000_000_000;

  return {
    rank,
    address: rank === 1 ? EXCHANGE : isHolder ? HOLDER : `akash1ranked${String(rank).padStart(32, "0")}`,
    isModuleAccount: false,
    available: String(isHolder ? 10_000_000_000_000 : total),
    delegated: isHolder ? "45000000000000" : "0",
    unbonding: isHolder ? "5000000000000" : "0",
    total: String(total),
    share: total / SUPPLY_UAKT
  };
}

function listActiveAccounts(searchParams: URLSearchParams): { data: { startsOn: string; points: ActiveAccountsPoint[] } } {
  const points = historyDays(searchParams).map(({ day, daysAgo }) => ({
    day,
    daily: 535 + daysAgo,
    weekly: 1_826 + daysAgo * 10,
    monthly: 12_013 + daysAgo * 50,
    firstSeen: 17
  }));

  return { data: { startsOn: "2021-03-08", points } };
}
