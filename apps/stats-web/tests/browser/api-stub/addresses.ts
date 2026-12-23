import type { AddressHoldings, AddressToken, BalanceChange } from "@/services/explorer-api/explorer-api.service";
import type { AddressDetail } from "@/types";

const DAY_MS = 86_400_000;
const NOW = Date.now();

export const HOLDER = "akash1holderholderholderholderholderholder0";
export const UNUSED_ADDRESS = "akash1unusedunusedunusedunusedunusedunused";
export const VALIDATOR_ACCOUNT = "akash1borealis";

const NOTHING: AddressToken = { denom: "uakt", total: "0", available: "0", vesting: "0", delegated: "0", unbonding: "0", rewards: "0", commission: "0" };

const HOLDER_HOLDINGS = holdingsOf({
  account: {
    type: "vesting",
    moduleName: null,
    vesting: {
      kind: "periodic",
      original: [{ denom: "uakt", amount: "400000000" }],
      unreleased: [{ denom: "uakt", amount: "100000000" }],
      startTime: "2024-01-01T00:00:00.000Z",
      endTime: isoIn(100),
      releases: [
        { time: "2025-01-01T00:00:00.000Z", coins: [{ denom: "uakt", amount: "300000000" }] },
        { time: isoIn(100), coins: [{ denom: "uakt", amount: "100000000" }] }
      ]
    }
  },
  tokens: [
    { ...NOTHING, denom: "ibc/unknownunknownunknownunknown", total: "1234", available: "1234" },
    { ...NOTHING, denom: "uact", total: "5000000", available: "5000000" },
    { ...NOTHING, total: "1000000000", available: "50000000", vesting: "50000000", delegated: "800000000", unbonding: "90000000", rewards: "10000000" }
  ],
  delegations: [
    { validator: validatorOf("Borealis", "bonded"), amount: "600000000", rewards: [{ denom: "uakt", amount: "10000000" }] },
    ...Array.from({ length: 9 }, (_, index) => ({ validator: validatorOf(`Small ${index}`, "bonded"), amount: "20000000", rewards: [] })),
    { validator: { ...validatorOf("Eclipse", "unbonding"), jailed: true }, amount: "20000000", rewards: [] },
    { validator: validatorOf("Emptied", "unbonded"), amount: "0", rewards: [] }
  ],
  unbondings: [
    { validator: validatorOf("Cirrus", "bonded"), creationHeight: 30_000_000, completionTime: isoIn(4.5), amount: "90000000" },
    { validator: validatorOf("Drizzle", "bonded"), creationHeight: 30_000_001, completionTime: "2026-01-01T00:00:00.000Z", amount: "1" }
  ]
});

const ACTIVITY: BalanceChange[] = [
  changeOf({ height: 30_074_270, amount: "2500000", balanceAfter: "50000000", counterparty: UNUSED_ADDRESS }),
  changeOf({ height: 30_074_260, amount: "-5000", balanceAfter: "47500000", reason: "fee" }),
  changeOf({ height: 30_074_250, amount: "5000000", balanceAfter: "5000000", denom: "uact", reason: "mint", txHash: null }),
  ...Array.from({ length: 30 }, (_, index) => changeOf({ height: 30_000_000 - index, amount: "1000000", reason: "reward" })),
  changeOf({ height: 0, amount: "7000000", balanceAfter: "7000000", reason: "genesis", datetime: null, txHash: null })
];

const ADDRESS_DETAIL: AddressDetail = {
  total: 1_000_000_000,
  available: 50_000_000,
  delegated: 800_000_000,
  rewards: 10_000_000,
  commission: 0,
  assets: [{ symbol: "AKT", amount: 50 }],
  delegations: [],
  redelegations: [],
  latestTransactions: []
};

export const ADDRESS_RESPONSES = {
  [`/explorer/v1/addresses/${HOLDER}/holdings`]: { data: HOLDER_HOLDINGS },
  [`/explorer/v1/addresses/${HOLDER}/balance-days`]: listBalanceDays,
  [`/explorer/v1/addresses/${HOLDER}/balance-history`]: listActivity,
  [`/explorer/v1/addresses/${UNUSED_ADDRESS}/balance-days`]: { data: { denom: "uakt", points: [] } },
  [`/explorer/v1/addresses/${UNUSED_ADDRESS}/balance-history`]: { data: { changes: [], nextCursor: null } },
  [`/explorer/v1/addresses/${UNUSED_ADDRESS}/holdings`]: { data: holdingsOf({ account: null }) },
  [`/explorer/v1/addresses/${VALIDATOR_ACCOUNT}/holdings`]: { data: holdingsOf({}) },
  [`/v1/addresses/${HOLDER}`]: ADDRESS_DETAIL
};

function listBalanceDays(searchParams: URLSearchParams) {
  const denom = searchParams.get("denom");
  const balances = denom === "uakt" ? ["10000000", "47500000", "50000000"] : ["0", "5000000"];
  const points = balances.map((balance, index) => ({ day: `2026-12-${20 + index}`, balance }));

  return { data: { denom, points: points.slice(-Number(searchParams.get("days"))) } };
}

/** Looks at one page of activity at a time however few of its rows match, like the API does for an account too busy to search in one go. */
function listActivity(searchParams: URLSearchParams) {
  const start = Number(searchParams.get("before")?.split("-")[1] ?? 0);
  const end = start + Number(searchParams.get("limit"));
  const [denom, reason, direction, from, to] = ["denom", "reason", "direction", "from", "to"].map(name => searchParams.get(name));
  const changes = ACTIVITY.slice(start, end).filter(
    change =>
      (!denom || change.denom === denom) &&
      (!reason || change.reason === reason) &&
      (!direction || change.amount.startsWith("-") === (direction === "out")) &&
      (!from || (change.datetime ?? "") >= from) &&
      (!to || (change.datetime ?? "") < to)
  );

  return { data: { changes, nextCursor: ACTIVITY.length > end ? `1-${end}` : null } };
}

function changeOf(input: Partial<BalanceChange>): BalanceChange {
  return {
    height: 30_000_000,
    datetime: input.height && input.height > 30_000_000 ? "2026-12-22T18:00:00.000Z" : "2026-12-10T18:00:00.000Z",
    txHash: "6D662050DFFACDCD333BD2F9EC55FD420C06575AB55BAA1527AE42690DB90C83",
    denom: "uakt",
    amount: "0",
    balanceAfter: "0",
    reason: "transfer",
    counterparty: null,
    ...input
  };
}

function holdingsOf(input: Partial<AddressHoldings>): AddressHoldings {
  return {
    height: 30_074_275,
    time: new Date(NOW).toISOString(),
    account: { type: "base", moduleName: null, vesting: null },
    tokens: [],
    delegations: [],
    unbondings: [],
    ...input
  };
}

function validatorOf(moniker: string, status: "bonded" | "unbonding" | "unbonded") {
  return { operatorAddress: `akashvaloper1${moniker.toLowerCase().replace(" ", "")}`, moniker, status, jailed: false };
}

function isoIn(days: number) {
  return new Date(NOW + days * DAY_MS).toISOString();
}
