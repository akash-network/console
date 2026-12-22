import type { Block, BlockDetail, DashboardData, MarketData, ProposalSummary, TransactionDetail, ValidatorSummaryDetail } from "@/types";

const LATEST_HEIGHT = 30_074_277;
const LATEST_BLOCK_TIME = Date.UTC(2026, 11, 22, 18, 16, 23);
const SECONDS_PER_BLOCK = 6;

export const PROPOSER = {
  address: "akash1gp957czryfgyvxwn3tfnyy2f0t9g2p4pgkqfnw",
  operatorAddress: "akashvaloper1gp957czryfgyvxwn3tfnyy2f0t9g2p4pz5w0ry",
  moniker: "Aurora Validators",
  avatarUrl: ""
};

export const RECIPIENT_ADDRESS = "akash1qvsus5qg8yhre7k2c78xkkw4nvqqgev7gv6gj6";

export const TRANSACTION: TransactionDetail = {
  height: LATEST_HEIGHT,
  datetime: new Date(LATEST_BLOCK_TIME).toISOString(),
  hash: "6D662050DFFACDCD333BD2F9EC55FD420C06575AB55BAA1527AE42690DB90C83",
  isSuccess: true,
  error: "",
  gasUsed: 139_900,
  gasWanted: 186_156,
  fee: 4_654,
  memo: "",
  multisigThreshold: 0,
  signers: [PROPOSER.address],
  messages: [
    {
      id: "6202d2f6-0af7-4cc2-9456-c762cb423f13",
      type: "/cosmos.bank.v1beta1.MsgSend",
      amount: 2_500_000,
      data: { fromAddress: PROPOSER.address, toAddress: RECIPIENT_ADDRESS, amount: [{ denom: "uakt", amount: "2500000" }] }
    }
  ]
};

export const BLOCKS: Block[] = Array.from({ length: 20 }, (_, index) => ({
  height: LATEST_HEIGHT - index,
  proposer: PROPOSER,
  transactionCount: index === 0 ? 1 : 0,
  datetime: new Date(LATEST_BLOCK_TIME - index * SECONDS_PER_BLOCK * 1000).toISOString()
}));

export const LATEST_BLOCK: BlockDetail = {
  height: LATEST_HEIGHT,
  proposer: PROPOSER,
  datetime: BLOCKS[0].datetime,
  hash: "A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90",
  gasUsed: TRANSACTION.gasUsed,
  gasWanted: TRANSACTION.gasWanted,
  transactions: [TRANSACTION]
};

const VALIDATORS: ValidatorSummaryDetail[] = [
  {
    rank: 1,
    operatorAddress: PROPOSER.operatorAddress,
    moniker: PROPOSER.moniker,
    votingPower: 10_660_054_126_284,
    votingPowerRatio: 0.145,
    commission: 0.05,
    identity: ""
  }
];

export const PROPOSALS: ProposalSummary[] = [
  proposalOf(354, "Akash Mainnet 22 Upgrade", "PROPOSAL_STATUS_PASSED"),
  proposalOf(353, "Fund the community call series", "PROPOSAL_STATUS_VOTING_PERIOD"),
  proposalOf(352, "Lower the minimum deposit", "PROPOSAL_STATUS_REJECTED")
];

const MARKET_DATA: MarketData = { price: 0.35, volume: 0, marketCap: 0, marketCapRank: 0, priceChange24h: 0, priceChangePercentage24: 0 };

const CAPACITY = { count: 57, cpu: 100_000, gpu: 382, memory: 1e13, storage: 1e14 };

const LEASE_STATS = {
  activeLeaseCount: 747,
  totalLeaseCount: 677_602,
  dailyLeaseCount: 812,
  totalUAktSpent: 2_807_787_507_235,
  dailyUAktSpent: 0,
  totalUActSpent: 3_280_281_587_832,
  dailyUActSpent: 11_346_118_419,
  totalUUsdSpent: 7_067_643_490_636,
  dailyUUsdSpent: 11_346_118_419,
  activeCPU: 4_914_615,
  activeGPU: 244,
  activeMemory: 20_779_590_591_104,
  activeStorage: 60_147_929_019_136
};

const DASHBOARD_DATA: DashboardData = {
  chainStats: {
    bondedTokens: 73_437_388_261_113,
    totalSupply: 301_120_735_419_553,
    communityPool: 5_214_154_106_427,
    inflation: 0.04,
    stakingAPR: 0.0492,
    height: LATEST_HEIGHT,
    transactionCount: 46_894_994
  },
  now: { ...LEASE_STATS, date: new Date(LATEST_BLOCK_TIME), height: LATEST_HEIGHT },
  compare: { ...LEASE_STATS, date: new Date(LATEST_BLOCK_TIME - 86_400_000), height: LATEST_HEIGHT - 14_800 },
  networkCapacity: {
    activeProviderCount: 57,
    activeCPU: 5_000,
    activeGPU: 257,
    activeMemory: 2e13,
    activeStorage: 6e13,
    pendingCPU: 0,
    pendingGPU: 0,
    pendingMemory: 0,
    pendingStorage: 0,
    availableCPU: 95_000,
    availableGPU: 125,
    availableMemory: 8e13,
    availableStorage: 9e14,
    totalCPU: 100_000,
    totalGPU: 382,
    totalMemory: 1e14,
    totalStorage: 1e15
  },
  networkCapacityStats: { now: CAPACITY, compare: CAPACITY },
  latestBlocks: BLOCKS,
  latestTransactions: [TRANSACTION]
};

export const API_RESPONSES: Record<string, unknown> = {
  "/unleash": { toggles: [{ name: "block_explorer", enabled: true, impressionData: false, variant: { name: "disabled", enabled: false } }] },
  "/v1/blockchain-status": { isBlockchainReachable: true, latestBlockHeight: LATEST_HEIGHT },
  "/v1/blocks": BLOCKS,
  [`/v1/blocks/${LATEST_HEIGHT}`]: LATEST_BLOCK,
  "/v1/dashboard-data": DASHBOARD_DATA,
  "/v1/market-data": MARKET_DATA,
  "/v1/proposals": PROPOSALS,
  "/v1/transactions": [TRANSACTION],
  [`/v1/transactions/${TRANSACTION.hash}`]: TRANSACTION,
  "/v1/validators": VALIDATORS
};

function proposalOf(id: number, title: string, status: string): ProposalSummary {
  return {
    id,
    title,
    status,
    submitTime: "2026-12-16T12:41:22.356Z",
    votingStartTime: "2026-12-16T12:42:32.693Z",
    votingEndTime: "2026-12-17T12:42:32.693Z",
    totalDeposit: 2_000_000_000
  };
}
