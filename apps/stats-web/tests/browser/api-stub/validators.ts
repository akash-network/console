import type {
  BlockSignature,
  NetworkPowerPoint,
  ProposalStatus,
  StakeChange,
  StakeChangePage,
  Validator,
  ValidatorDelegators,
  ValidatorDetail,
  ValidatorPowerPoint,
  ValidatorProposalVotes,
  ValidatorStakeFlows,
  VoteOption
} from "@/services/explorer-api/explorer-api.service";
import type { ValidatorDetail as ConsoleApiValidatorDetail } from "@/types";

const UPTIME_WINDOW = 10_000;

const EXPLORER_VALIDATORS: Validator[] = [
  validatorOf("Aurora Validators", { tokens: "30000000000000", votingPowerShare: 0.3, commission: "0.050000000000000000", cast: 17, missed: 0 }),
  validatorOf("Borealis", { tokens: "25000000000000", votingPowerShare: 0.25, commission: "0.010000000000000000", cast: 173, missed: 25 }),
  validatorOf("Cirrus", { tokens: "24000000000000", votingPowerShare: 0.24, commission: "0.200000000000000000", cast: 90, missed: 1200 }),
  validatorOf("Drizzle", { tokens: "21000000000000", votingPowerShare: 0.21, commission: "0.100000000000000000", cast: 0, missed: 3 }),
  validatorOf("Eclipse", { tokens: "4000000000", votingPowerShare: null, commission: "0.030000000000000000", cast: 40, missed: null })
];

const LATEST_COMMIT = 30_074_277;
const PROPOSED_BLOCK_COUNT = 12;

const VOTING_RECORD: ValidatorProposalVotes = {
  createdTime: "2022-01-03T19:14:29.016Z",
  possible: 3,
  cast: 2,
  proposals: [
    votedProposalOf(60, "Fund the community call series", "voting_period", null),
    votedProposalOf(59, null, "passed", "yes"),
    votedProposalOf(57, "Mainnet upgrade 57", "passed", null),
    votedProposalOf(56, "Mainnet upgrade 56", "rejected", "no_with_veto")
  ]
};

const CIRRUS = { operatorAddress: "akashvaloper1cirrus", moniker: "Cirrus", avatarUrl: null };

const STAKE_CHANGES: StakeChange[] = [
  stakeChangeOf("cancel_undelegation", "2000000"),
  stakeChangeOf("undelegate", "5000000"),
  stakeChangeOf("redelegate_out", "70000000000", CIRRUS),
  ...Array.from({ length: 9 }, () => stakeChangeOf("delegate", "1500000")),
  stakeChangeOf("redelegate_in", "250000", CIRRUS)
];

const DELEGATOR_COUNT = 12;

const VALIDATOR_DETAILS: ValidatorDetail[] = [
  detailOf(EXPLORER_VALIDATORS[1], {
    details: "Runs from the north",
    website: "borealis.example",
    signatures: ["commit", "missed", "nil", "commit"],
    outstandingRewards: [{ denom: "uakt", amount: "1500000.250000000000000000" }],
    accumulatedCommission: []
  }),
  detailOf(EXPLORER_VALIDATORS[4], {
    inactiveSince: "2026-12-03T10:00:00.000Z",
    signatures: ["none", "none"],
    outstandingRewards: null,
    accumulatedCommission: null
  })
];

export const EXPLORER_VALIDATOR_RESPONSES = {
  "/explorer/v1/validators": { data: EXPLORER_VALIDATORS },
  "/explorer/v1/validator-power-history": listPowerHistory,
  ...Object.fromEntries(
    VALIDATOR_DETAILS.flatMap(validator => [
      [`/explorer/v1/validators/${validator.operatorAddress}`, { data: validator }],
      [`/explorer/v1/validators/${validator.operatorAddress}/blocks`, validator.status === "bonded" ? listBlocks : { data: { blocks: [], nextCursor: null } }],
      [`/explorer/v1/validators/${validator.operatorAddress}/proposal-votes`, { data: VOTING_RECORD }],
      [`/explorer/v1/validators/${validator.operatorAddress}/power-history`, listValidatorPowerHistory],
      [`/explorer/v1/validators/${validator.operatorAddress}/delegators`, listDelegators],
      [`/explorer/v1/validators/${validator.operatorAddress}/stake-changes`, listStakeChanges],
      [`/explorer/v1/validators/${validator.operatorAddress}/stake-flows`, listStakeFlows],
      [`/v1/validators/${validator.operatorAddress}`, toConsoleApiValidator(validator)]
    ])
  )
};

function votedProposalOf(id: number, title: string | null, status: ProposalStatus, option: VoteOption | null): ValidatorProposalVotes["proposals"][number] {
  return {
    id,
    title,
    status,
    kind: "text",
    votingEndTime: "2026-12-17T12:42:32.693Z",
    vote: option && { options: [{ option, weight: "1.000000000000000000" }], height: 29_984_834, datetime: "2026-12-16T17:05:59.249Z" }
  };
}

function stakeChangeOf(type: StakeChange["type"], amount: string, otherValidator: StakeChange["otherValidator"] = null): StakeChange {
  return {
    type,
    amount,
    otherValidator,
    delegator: "akash1delegatorone",
    height: LATEST_COMMIT,
    datetime: "2026-12-22T18:00:00.000Z",
    txHash: "6E57F98308619A8A"
  };
}

const STAKE_CHANGE_TYPES_BY_FILTER: Record<string, StakeChange["type"][]> = {
  delegate: ["delegate"],
  undelegate: ["undelegate", "cancel_undelegation"],
  redelegate: ["redelegate_in", "redelegate_out"]
};

function listStakeChanges(searchParams: URLSearchParams): { data: StakeChangePage } {
  const types = STAKE_CHANGE_TYPES_BY_FILTER[searchParams.get("type") ?? ""];
  const start = Number(searchParams.get("before")?.split("-")[1] ?? 0);
  const end = start + Number(searchParams.get("limit"));
  const changes = STAKE_CHANGES.filter(change => !types || types.includes(change.type));

  return { data: { changes: changes.slice(start, end), nextCursor: changes.length > end ? `${LATEST_COMMIT}-${end}` : null } };
}

function listDelegators(searchParams: URLSearchParams): { data: ValidatorDelegators } {
  const start = Number(searchParams.get("before")?.split("-")[1] ?? 0);
  const end = start + Number(searchParams.get("limit"));
  const delegators = Array.from({ length: DELEGATOR_COUNT }, (_, index) => ({
    address: index === 1 ? "akash1borealis" : `akash1delegator${index}`,
    amount: String((DELEGATOR_COUNT - index) * 1_000_000_000_000),
    share: (DELEGATOR_COUNT - index) / 100
  }));

  return { data: { delegators: delegators.slice(start, end), nextCursor: delegators.length > end ? `1.000000000000000000-${end}` : null } };
}

function historyDays(searchParams: URLSearchParams) {
  const count = Math.min(Number(searchParams.get("days")), 40);

  return Array.from({ length: count }, (_, index) => ({
    day: new Date(Date.UTC(2026, 11, 22 - count + 1 + index)).toISOString().slice(0, 10),
    daysAgo: count - 1 - index
  }));
}

function listValidatorPowerHistory(searchParams: URLSearchParams): { data: { startsOn: string; points: ValidatorPowerPoint[] } } {
  const points = historyDays(searchParams).map(({ day, daysAgo }) => ({ day, power: 25_000_000 - daysAgo * 10_000, share: 0.25 - daysAgo * 0.001 }));

  return { data: { startsOn: "2021-03-08", points } };
}

function listPowerHistory(searchParams: URLSearchParams): { data: { startsOn: string; points: NetworkPowerPoint[] } } {
  const points = historyDays(searchParams).map(({ day, daysAgo }) => ({
    day,
    power: 100_000_000 - daysAgo * 50_000,
    validators: 4,
    top1: 0.3,
    top5: 1 - daysAgo * 0.0001,
    top10: 1,
    validatorsToHalt: 2
  }));

  return { data: { startsOn: "2021-03-08", points } };
}

function listStakeFlows(searchParams: URLSearchParams): { data: ValidatorStakeFlows } {
  const isDay = searchParams.get("days") === "1";

  return {
    data: {
      delegated: "13500000",
      undelegated: "5000000",
      undelegationCancelled: "2000000",
      redelegatedIn: isDay ? "0" : "250000",
      redelegatedOut: isDay ? "0" : "70000000000",
      net: isDay ? "10500000" : "-69989250000",
      validators: isDay ? [] : [{ validator: CIRRUS, redelegatedIn: "250000", redelegatedOut: "70000000000", net: "-69999750000" }]
    }
  };
}

function listBlocks(searchParams: URLSearchParams) {
  const before = Number(searchParams.get("before") ?? Infinity);
  const limit = Number(searchParams.get("limit"));
  const heights = Array.from({ length: PROPOSED_BLOCK_COUNT }, (_, index) => LATEST_COMMIT - index * 70).filter(height => height < before);
  const blocks = heights.slice(0, limit).map(height => ({ height, datetime: "2026-12-22T18:00:00.000Z", hash: "6E57F98308619A8A", transactionCount: 5 }));

  return { data: { blocks, nextCursor: heights.length > limit ? blocks[limit - 1].height : null } };
}

function detailOf(
  validator: Validator,
  {
    signatures,
    ...detail
  }: Partial<ValidatorDetail> & Pick<ValidatorDetail, "outstandingRewards" | "accumulatedCommission"> & { signatures: BlockSignature["signature"][] }
): ValidatorDetail {
  return {
    ...validator,
    details: null,
    securityContact: null,
    minSelfDelegation: "1",
    unbondingHeight: null,
    unbondingTime: null,
    inactiveSince: null,
    selfDelegation: "6000000",
    delegatorCount: 3085,
    recentBlocks: {
      window: UPTIME_WINDOW,
      proposed: PROPOSED_BLOCK_COUNT,
      signatures: signatures.map((signature, index) => ({ height: LATEST_COMMIT - index, signature, proposed: index === 0 && signature === "commit" }))
    },
    ...detail
  };
}

function toConsoleApiValidator({ operatorAddress, moniker, tokens }: ValidatorDetail): ConsoleApiValidatorDetail {
  return {
    rank: 1,
    operatorAddress,
    address: operatorAddress,
    moniker: moniker ?? "",
    votingPower: Number(tokens),
    commission: 0.01,
    maxCommission: 0.2,
    maxCommissionChange: 0.01,
    identity: "",
    description: "The previous page",
    website: ""
  };
}

function validatorOf(
  moniker: string,
  input: { tokens: string; votingPowerShare: number | null; commission: string; cast: number; missed: number | null }
): Validator {
  const address = moniker.toLowerCase().replace(" ", "");
  const isActive = input.votingPowerShare !== null;

  return {
    moniker,
    operatorAddress: `akashvaloper1${address}`,
    accountAddress: `akash1${address}`,
    consensusAddress: `akashvalcons1${address}`,
    hexAddress: null,
    identity: null,
    website: null,
    avatarUrl: null,
    status: isActive ? "bonded" : "unbonded",
    jailed: !isActive,
    tokens: input.tokens,
    votingPowerShare: input.votingPowerShare,
    delegatorShares: input.tokens,
    commission: { rate: input.commission, maxRate: "0.200000000000000000", maxChangeRate: "0.010000000000000000" },
    uptime: {
      window: UPTIME_WINDOW,
      fromHeight: 30_064_278,
      toHeight: 30_074_277,
      signed: input.missed === null ? 0 : UPTIME_WINDOW - input.missed,
      missed: input.missed ?? 0,
      ratio: input.missed === null ? null : (UPTIME_WINDOW - input.missed) / UPTIME_WINDOW
    },
    votingRecord: { createdTime: null, possible: 173, cast: input.cast }
  };
}
