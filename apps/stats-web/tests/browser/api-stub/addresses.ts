import type { AddressHoldings, AddressToken } from "@/services/explorer-api/explorer-api.service";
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
  [`/explorer/v1/addresses/${UNUSED_ADDRESS}/holdings`]: { data: holdingsOf({ account: null }) },
  [`/explorer/v1/addresses/${VALIDATOR_ACCOUNT}/holdings`]: { data: holdingsOf({}) },
  [`/v1/addresses/${HOLDER}`]: ADDRESS_DETAIL
};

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
