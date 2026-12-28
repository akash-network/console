import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  serial,
  smallint,
  text,
  timestamp,
  uniqueIndex
} from "drizzle-orm/pg-core";

import type { ProviderAttribute } from "@src/akash/akash-changes";
import { bytea } from "@src/db/bytea";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { TxSigner } from "@src/pipeline/tx-signers";

export const cosmosSchema = pgSchema("cosmos");

export const Blocks = cosmosSchema.table(
  "blocks",
  {
    height: bigint("height", { mode: "number" }).primaryKey(),
    datetime: timestamp("datetime", { withTimezone: true }).notNull(),
    hash: bytea("hash").notNull(),
    parentHash: bytea("parent_hash"),
    proposerAddress: text("proposer_address").notNull(),
    txCount: integer("tx_count").notNull()
  },
  t => [
    index("blocks_datetime_idx").on(t.datetime),
    index("blocks_hash_idx").using("hash", t.hash),
    index("blocks_proposer_address_height_idx").on(t.proposerAddress, t.height)
  ]
);

export interface FeeCoin {
  denom: string;
  amount: string;
}

/** A b-tree entry holds at most about 2,700 bytes and a block can carry a transaction with a longer memo, so the memo index and the lookups through it stop at this many characters. */
export const MAX_INDEXED_MEMO_LENGTH = 256;

export const Transactions = cosmosSchema.table(
  "transactions",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    index: integer("index").notNull(),
    hash: bytea("hash").notNull(),
    code: integer("code").notNull(),
    gasUsed: bigint("gas_used", { mode: "number" }).notNull(),
    gasWanted: bigint("gas_wanted", { mode: "number" }).notNull(),
    fee: jsonb("fee").$type<FeeCoin[]>().notNull(),
    feePayer: text("fee_payer"),
    feeGranter: text("fee_granter"),
    memo: text("memo"),
    timeoutHeight: numeric("timeout_height", { precision: 20, scale: 0 }),
    signers: jsonb("signers").$type<TxSigner[]>().notNull().default([]),
    codespace: text("codespace"),
    errorLog: text("error_log")
  },
  t => [
    primaryKey({ columns: [t.height, t.index] }),
    index("transactions_hash_idx").using("hash", t.hash),
    index("transactions_memo_height_idx")
      .on(t.memo, t.height, t.index)
      .where(sql`length(${t.memo}) <= ${sql.raw(String(MAX_INDEXED_MEMO_LENGTH))}`),
    index("transactions_failed_height_idx")
      .on(t.height, t.index, t.code, t.codespace)
      .where(sql`${t.code} <> 0`)
  ]
);

export const MessageTypes = cosmosSchema.table(
  "message_types",
  {
    id: serial("id").primaryKey(),
    type: text("type").notNull()
  },
  t => [uniqueIndex("message_types_type_idx").on(t.type)]
);

export const Messages = cosmosSchema.table(
  "messages",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index").notNull(),
    index: integer("index").notNull(),
    typeId: integer("type_id")
      .notNull()
      .references(() => MessageTypes.id),
    body: jsonb("body")
  },
  t => [primaryKey({ columns: [t.height, t.txIndex, t.index] }), index("messages_type_id_height_idx").on(t.typeId, t.height, t.txIndex, t.index)]
);

export const EventTypes = cosmosSchema.table(
  "event_types",
  {
    id: serial("id").primaryKey(),
    type: text("type").notNull()
  },
  t => [uniqueIndex("event_types_type_idx").on(t.type)]
);

export interface BlockEventLog {
  block: ExplorerEvent[];
  transactions: { index: number; events: ExplorerEvent[] }[];
}

/** One row per block with any events; `events` is the brotli-compressed JSON of a {@link BlockEventLog}, about half the size Postgres's own compression reaches. */
export const BlockEvents = cosmosSchema.table(
  "block_events",
  {
    height: bigint("height", { mode: "number" }).primaryKey(),
    typeIds: integer("type_ids").array().notNull(),
    events: bytea("events").notNull()
  },
  t => [index("block_events_type_ids_idx").using("gin", t.typeIds)]
);

/**
 * Messages whose body failed to decode keep their raw bytes and error here, so registering the
 * type later and replaying the range can heal the null body. Re-committing a height clears its
 * rows first, and a new dead-letter row is only inserted when the matching message body is still
 * null, so a clean replay (or a later writer that already decoded the message) leaves no stale
 * rows behind.
 */
export const MessageDeadLetters = cosmosSchema.table(
  "message_dead_letters",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index").notNull(),
    index: integer("index").notNull(),
    typeId: integer("type_id")
      .notNull()
      .references(() => MessageTypes.id),
    raw: bytea("raw").notNull(),
    error: text("error").notNull()
  },
  t => [primaryKey({ columns: [t.height, t.txIndex, t.index] }), index("message_dead_letters_type_id_idx").on(t.typeId)]
);

export const IndexerState = pgTable("indexer_state", {
  stream: text("stream").primaryKey(),
  lastHeight: bigint("last_height", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull()
});

/** Secondary indexes dropped for a heavy backfill, kept until a run without `BACKFILL_DEFER_INDEXES` recreates them from `DEFERRABLE_INDEXES`; `definition` only records what was dropped. */
export const IndexerDeferredIndexes = pgTable("indexer_deferred_indexes", {
  name: text("name").primaryKey(),
  definition: text("definition").notNull(),
  deferredAt: timestamp("deferred_at", { withTimezone: true }).notNull()
});

/**
 * Why an address change happened. Only `genesis` is written today (L-3); the ongoing per-block
 * reasons (transfer/fee/staking/...) land with the balance ledger in L-4. New values are added via
 * migration (Postgres allows ALTER TYPE ... ADD VALUE) rather than editing this list retroactively.
 */
export const balanceChangeReason = cosmosSchema.enum("balance_change_reason", [
  "genesis",
  "transfer",
  "fee",
  "reward",
  "commission",
  "slash",
  "gov",
  "ibc",
  "escrow",
  "bme",
  "mint",
  "burn",
  "staking",
  "unrecorded_history"
]);

/** Addresses interned once and referenced by integer id, mirroring the message_types lookup. */
export const Accounts = cosmosSchema.table(
  "accounts",
  {
    id: serial("id").primaryKey(),
    address: text("address").notNull(),
    accountNumber: bigint("account_number", { mode: "number" }),
    accountType: text("account_type"),
    isModuleAccount: boolean("is_module_account").notNull().default(false)
  },
  t => [uniqueIndex("accounts_address_idx").on(t.address)]
);

/** Current per-denom balance for each account, updated in the same transaction as the ledger. */
export const AccountBalances = cosmosSchema.table(
  "account_balances",
  {
    accountId: integer("account_id")
      .notNull()
      .references(() => Accounts.id),
    denom: text("denom").notNull(),
    amount: numeric("amount", { precision: 38, scale: 0 }).notNull()
  },
  t => [
    primaryKey({ columns: [t.accountId, t.denom] }),
    index("account_balances_other_denom_idx")
      .on(t.denom)
      .where(sql`${t.denom} <> 'uakt'`)
  ]
);

/** Where each token came from, who holds it and its price, as the `tokens` job last found; its supply is in the network info. */
export const Tokens = cosmosSchema.table("tokens", {
  denom: text("denom").primaryKey(),
  path: text("path"),
  holderCount: integer("holder_count").notNull(),
  priceUsd: numeric("price_usd"),
  pricedAt: timestamp("priced_at", { withTimezone: true })
});

/** Append-only ledger of balance changes. `numeric(38,0)` never loses precision on u-denom amounts the way DOUBLE does. */
export const BalanceChanges = cosmosSchema.table(
  "balance_changes",
  {
    accountId: integer("account_id")
      .notNull()
      .references(() => Accounts.id),
    denom: text("denom").notNull(),
    delta: numeric("delta", { precision: 38, scale: 0 }).notNull(),
    balanceAfter: numeric("balance_after", { precision: 38, scale: 0 }).notNull(),
    reason: balanceChangeReason("reason").notNull(),
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index"),
    eventIndex: integer("event_index").notNull(),
    counterpartyAccountId: integer("counterparty_account_id").references(() => Accounts.id)
  },
  t => [
    primaryKey({ columns: [t.height, t.eventIndex] }),
    index("balance_changes_account_denom_height_idx").on(t.accountId, t.denom, t.height),
    index("balance_changes_account_height_idx").on(t.accountId, t.height, t.eventIndex)
  ]
);

/** Consensus bond status, mirroring cosmos `BondStatus` minus the never-valid `UNSPECIFIED`. Written by the staking snapshot. */
export const validatorStatus = cosmosSchema.enum("validator_status", ["unbonded", "unbonding", "bonded"]);

export const Validators = cosmosSchema.table("validators", {
  operatorAddress: text("operator_address").primaryKey(),
  accountAddress: text("account_address"),
  hexAddress: text("hex_address"),
  moniker: text("moniker"),
  identity: text("identity"),
  website: text("website"),
  details: text("details"),
  securityContact: text("security_contact"),
  commissionRate: numeric("commission_rate", { precision: 20, scale: 18 }),
  commissionMaxRate: numeric("commission_max_rate", { precision: 20, scale: 18 }),
  commissionMaxChangeRate: numeric("commission_max_change_rate", { precision: 20, scale: 18 }),
  minSelfDelegation: numeric("min_self_delegation", { precision: 38, scale: 0 }),
  /** Bond status, self-bonded stake and shares come from the staking snapshot, not from messages, so genesis-seeded rows carry them as null until the first snapshot. */
  jailed: boolean("jailed").notNull().default(false),
  status: validatorStatus("status"),
  tokens: numeric("tokens", { precision: 38, scale: 0 }),
  delegatorShares: numeric("delegator_shares", { precision: 38, scale: 18 }),
  unbondingHeight: bigint("unbonding_height", { mode: "number" }),
  unbondingTime: timestamp("unbonding_time", { withTimezone: true }),
  /** Rewards the chain holds for the validator and its delegators, the validator's own commission included. */
  outstandingRewards: jsonb("outstanding_rewards").$type<FeeCoin[]>(),
  accumulatedCommission: jsonb("accumulated_commission").$type<FeeCoin[]>(),
  /** Resolved by the jobs role from the on-chain `identity` (a Keybase key suffix); the staking snapshot never touches these. */
  keybaseUsername: text("keybase_username"),
  keybaseAvatarUrl: text("keybase_avatar_url")
});

export const jobRunStatus = pgEnum("job_run_status", ["running", "success", "failure"]);

/** Last outcome of each scheduled job in the jobs role, so a failing scrape is visible on `/v1/status` without reading logs. */
export const JobRuns = pgTable("job_runs", {
  name: text("name").primaryKey(),
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }).notNull(),
  lastFinishedAt: timestamp("last_finished_at", { withTimezone: true }),
  lastStatus: jobRunStatus("last_status").notNull(),
  lastError: text("last_error"),
  successCount: integer("success_count").notNull().default(0),
  failureCount: integer("failure_count").notNull().default(0)
});

export const Delegations = cosmosSchema.table(
  "delegations",
  {
    delegatorAccountId: integer("delegator_account_id")
      .notNull()
      .references(() => Accounts.id),
    validatorOperatorAddress: text("validator_operator_address").notNull(),
    shares: numeric("shares", { precision: 38, scale: 18 }).notNull()
  },
  t => [
    primaryKey({ columns: [t.delegatorAccountId, t.validatorOperatorAddress] }),
    index("delegations_validator_shares_idx").on(t.validatorOperatorAddress, t.shares, t.delegatorAccountId)
  ]
);

/**
 * In-flight undelegations, one row per unbonding entry. `creationHeight` distinguishes a delegator's
 * concurrent entries against the same validator, so it completes the primary key. Fully replaced from the
 * staking snapshot rather than tracked incrementally, since an entry disappears silently once it matures.
 */
export const UnbondingDelegations = cosmosSchema.table(
  "unbonding_delegations",
  {
    delegatorAccountId: integer("delegator_account_id")
      .notNull()
      .references(() => Accounts.id),
    validatorOperatorAddress: text("validator_operator_address").notNull(),
    creationHeight: bigint("creation_height", { mode: "number" }).notNull(),
    completionTime: timestamp("completion_time", { withTimezone: true }).notNull(),
    initialBalance: numeric("initial_balance", { precision: 38, scale: 0 }).notNull(),
    balance: numeric("balance", { precision: 38, scale: 0 }).notNull()
  },
  t => [primaryKey({ columns: [t.delegatorAccountId, t.validatorOperatorAddress, t.creationHeight] })]
);

export const stakingUnbondingType = cosmosSchema.enum("staking_unbonding_type", ["unbond", "cancel"]);

/**
 * One row per started or cancelled unbonding, read from the transaction events so authz-wrapped messages are included.
 * `ordinal` is the event's position among the block's unbonding events, so committing a block again conflicts instead of duplicating.
 */
export const StakingUnbondings = cosmosSchema.table(
  "staking_unbondings",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    txIndex: integer("tx_index").notNull(),
    type: stakingUnbondingType("type").notNull(),
    delegatorAccountId: integer("delegator_account_id")
      .notNull()
      .references(() => Accounts.id),
    validatorOperatorAddress: text("validator_operator_address").notNull(),
    amount: numeric("amount", { precision: 38, scale: 0 }).notNull(),
    /** Set on an unbond: when the unbonded stake becomes liquid. */
    completionTime: timestamp("completion_time", { withTimezone: true }),
    /** Set on a cancellation: the height of the unbonding entry it takes stake back from. */
    creationHeight: bigint("creation_height", { mode: "number" })
  },
  t => [
    primaryKey({ columns: [t.height, t.ordinal] }),
    index("staking_unbondings_delegator_account_id_idx").on(t.delegatorAccountId),
    index("staking_unbondings_completion_time_idx").on(t.completionTime)
  ]
);

export const stakeChangeType = cosmosSchema.enum("stake_change_type", ["delegate", "undelegate", "cancel_undelegation", "redelegate_in", "redelegate_out"]);

/**
 * One row per movement of a delegator's stake at one validator, read from the messages; a redelegation is a `redelegate_out` row at the validator it leaves
 * and a `redelegate_in` row at the one it reaches, each naming the other. A validator is stored as its operator's account, to keep the rows narrow.
 */
export const StakeChanges = cosmosSchema.table(
  "stake_changes",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    txIndex: integer("tx_index").notNull(),
    type: stakeChangeType("type").notNull(),
    delegatorAccountId: integer("delegator_account_id")
      .notNull()
      .references(() => Accounts.id),
    validatorAccountId: integer("validator_account_id")
      .notNull()
      .references(() => Accounts.id),
    otherValidatorAccountId: integer("other_validator_account_id").references(() => Accounts.id),
    amount: numeric("amount", { precision: 38, scale: 0 }).notNull()
  },
  t => [
    primaryKey({ columns: [t.height, t.ordinal] }),
    index("stake_changes_validator_height_idx").on(t.validatorAccountId, t.height, t.ordinal),
    index("stake_changes_validator_other_height_idx")
      .on(t.validatorAccountId, t.height, t.ordinal)
      .where(sql`${t.type} <> 'delegate'`),
    index("stake_changes_delegator_height_idx").on(t.delegatorAccountId, t.height, t.ordinal)
  ]
);

/**
 * The voting power a validator ended a day with, one row per day on which it changed; a day without a row kept the power of the row before it. It is the chain's own
 * figure from the block results, in whole tokens, so slashes and leaving the active set (zero) are in it. Keyed by the consensus address, which is all an update names.
 */
export const ValidatorPowerDays = cosmosSchema.table(
  "validator_power_days",
  {
    hexAddress: text("hex_address").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    power: bigint("power", { mode: "number" }).notNull(),
    height: bigint("height", { mode: "number" }).notNull()
  },
  t => [primaryKey({ columns: [t.hexAddress, t.day] })]
);

/**
 * Address activity log: one row per (address, tx), with `roles` the bit set of how the address took part (see `account-tx-roles`).
 * The leading `(accountId, height)` of the primary key serves "list an address's activity newest-first".
 */
export const AccountTxs = cosmosSchema.table(
  "account_txs",
  {
    accountId: integer("account_id")
      .notNull()
      .references(() => Accounts.id),
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index").notNull(),
    roles: smallint("roles").notNull()
  },
  t => [primaryKey({ columns: [t.accountId, t.height, t.txIndex] })]
);

/** Proposal lifecycle. `deposit_period` on submission; the EndBlock gov events drive the terminal states. */
export const proposalStatus = cosmosSchema.enum("proposal_status", ["deposit_period", "voting_period", "passed", "rejected", "failed"]);

export const voteOption = cosmosSchema.enum("vote_option", ["yes", "abstain", "no", "no_with_veto"]);

/** One weighted vote option, matching cosmos `WeightedVoteOption` (a plain `MsgVote` is stored as a single weight-1 option). */
export interface WeightedVoteOption {
  option: (typeof voteOption.enumValues)[number];
  weight: string;
}

/** The chain's running tally of a proposal in voting, as of one height. */
export interface LiveTally {
  yes: string;
  abstain: string;
  no: string;
  noWithVeto: string;
  height: number;
  time: string;
}

/**
 * Governance proposals, keyed by their on-chain id (assigned in the `submit_proposal` event, not the message).
 * `title`/`summary` are populated for gov v1 proposals; a v1beta1 proposal keeps its legacy content under
 * `messages`. The blocks give the voting start; the deposit end, voting end and final tally come from the chain's own copy
 * through the `gov-proposals` job, since neither the gov params nor the power-weighted tally is in the events. The same job
 * adds the proposals the chain carried over in its genesis, which no block submitted, so `submit_height` is null for those.
 */
export const Proposals = cosmosSchema.table("proposals", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  proposerAccountId: integer("proposer_account_id").references(() => Accounts.id),
  title: text("title"),
  summary: text("summary"),
  messages: jsonb("messages"),
  metadata: text("metadata"),
  status: proposalStatus("status").notNull(),
  expedited: boolean("expedited"),
  failedReason: text("failed_reason"),
  submitTime: timestamp("submit_time", { withTimezone: true }),
  depositEndTime: timestamp("deposit_end_time", { withTimezone: true }),
  votingStartTime: timestamp("voting_start_time", { withTimezone: true }),
  votingEndTime: timestamp("voting_end_time", { withTimezone: true }),
  totalDeposit: jsonb("total_deposit").$type<FeeCoin[]>(),
  finalTallyYes: numeric("final_tally_yes", { precision: 38, scale: 0 }),
  finalTallyAbstain: numeric("final_tally_abstain", { precision: 38, scale: 0 }),
  finalTallyNo: numeric("final_tally_no", { precision: 38, scale: 0 }),
  finalTallyNoWithVeto: numeric("final_tally_no_with_veto", { precision: 38, scale: 0 }),
  liveTally: jsonb("live_tally").$type<LiveTally>(),
  submitHeight: bigint("submit_height", { mode: "number" })
});

/** Latest vote per (proposal, voter) — a re-vote overwrites the prior one, mirroring chain state. */
export const ProposalVotes = cosmosSchema.table(
  "proposal_votes",
  {
    proposalId: bigint("proposal_id", { mode: "number" }).notNull(),
    voterAccountId: integer("voter_account_id")
      .notNull()
      .references(() => Accounts.id),
    options: jsonb("options").$type<WeightedVoteOption[]>().notNull(),
    height: bigint("height", { mode: "number" }).notNull()
  },
  t => [primaryKey({ columns: [t.proposalId, t.voterAccountId] })]
);

/** One row per depositor per block — same-block deposits are summed by the deriver, so re-committing a block is idempotent and no deposit is lost. `Proposals.total_deposit` is the sum of these rows. */
export const ProposalDeposits = cosmosSchema.table(
  "proposal_deposits",
  {
    proposalId: bigint("proposal_id", { mode: "number" }).notNull(),
    depositorAccountId: integer("depositor_account_id")
      .notNull()
      .references(() => Accounts.id),
    amount: jsonb("amount").$type<FeeCoin[]>().notNull(),
    height: bigint("height", { mode: "number" }).notNull()
  },
  t => [primaryKey({ columns: [t.proposalId, t.depositorAccountId, t.height] })]
);

/** Each module's params as the chain renders them to JSON, keyed by module name. */
export type NetworkParams = Record<string, Record<string, unknown>>;

/** What the queried node runs, each version without a leading `v`. */
export interface ChainSoftware {
  chainId: string;
  akash: string;
  cosmosSdk: string;
  cometBft: string;
}

/** The chain's latest supply, staking pool, inflation, community pool and module params, replaced by each `network-info` job run; no history is kept. */
export const NetworkInfo = cosmosSchema.table(
  "network_info",
  {
    id: integer("id").primaryKey(),
    height: bigint("height", { mode: "number" }).notNull(),
    time: timestamp("time", { withTimezone: true }).notNull(),
    supply: jsonb("supply").$type<FeeCoin[]>().notNull(),
    bondDenom: text("bond_denom").notNull(),
    bondedTokens: numeric("bonded_tokens", { precision: 38, scale: 0 }).notNull(),
    notBondedTokens: numeric("not_bonded_tokens", { precision: 38, scale: 0 }).notNull(),
    bondedRatio: numeric("bonded_ratio", { precision: 38, scale: 18 }),
    inflation: numeric("inflation", { precision: 38, scale: 18 }).notNull(),
    annualProvisions: numeric("annual_provisions", { precision: 38, scale: 18 }).notNull(),
    communityPool: jsonb("community_pool").$type<FeeCoin[]>().notNull(),
    params: jsonb("params").$type<NetworkParams>().notNull(),
    software: jsonb("software").$type<ChainSoftware>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [check("network_info_singleton_check", sql`${t.id} = 1`)]
);

export const ibcTransferDirection = cosmosSchema.enum("ibc_transfer_direction", ["in", "out"]);

/** An arrival is received or refused by Akash and a departure by the other chain, which can also let it time out; what is refused or timed out goes back to its sender. */
export const ibcTransferOutcome = cosmosSchema.enum("ibc_transfer_outcome", ["received", "refused", "timed_out"]);

/** Each token transfer with another chain, folded from the stored events by the `ibc-transfers` job. The packet names both addresses, and only the one on Akash is proven. */
export const IbcTransfers = cosmosSchema.table(
  "ibc_transfers",
  {
    direction: ibcTransferDirection("direction").notNull(),
    channel: integer("channel").notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index").notNull(),
    denom: text("denom").notNull(),
    amount: numeric("amount", { precision: 78, scale: 0 }).notNull(),
    sender: text("sender").notNull(),
    receiver: text("receiver").notNull(),
    /** Null while a departure waits for its outcome. */
    outcome: ibcTransferOutcome("outcome"),
    settledHeight: bigint("settled_height", { mode: "number" }),
    /** The account that paid to bring the packet over or its outcome back. */
    relayer: text("relayer")
  },
  t => [
    primaryKey({ columns: [t.direction, t.channel, t.sequence] }),
    index("ibc_transfers_height_idx").on(t.height, t.txIndex),
    index("ibc_transfers_channel_height_idx").on(t.channel, t.direction, t.height, t.txIndex),
    index("ibc_transfers_waiting_idx")
      .on(t.channel, t.height)
      .where(sql`${t.outcome} IS NULL`),
    index("ibc_transfers_failed_idx")
      .on(t.height, t.txIndex)
      .where(sql`${t.outcome} IN ('refused', 'timed_out')`)
  ]
);

export const ibcChannelState = cosmosSchema.enum("ibc_channel_state", ["opening", "open", "closed"]);

export const ibcClientStatus = cosmosSchema.enum("ibc_client_status", ["active", "expired", "frozen", "unknown"]);

/** The channels tokens can move over, replaced as a whole by each run of the `ibc-channels` job. */
export const IbcChannels = cosmosSchema.table("ibc_channels", {
  channel: integer("channel").primaryKey(),
  state: ibcChannelState("state").notNull(),
  counterpartyChannel: text("counterparty_channel"),
  /** The light client Akash follows the other chain with, and what that chain calls itself, which nobody checks. */
  client: text("client").notNull(),
  chainId: text("chain_id"),
  /** Only asked for an open channel. Nothing can move over one whose client is not active. */
  clientStatus: ibcClientStatus("client_status"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull()
});

/** The accounts that hold the most AKT, staked and unbonding included, replaced as a whole by each run of the `account-ranks` job. */
export const AccountRanks = cosmosSchema.table("account_ranks", {
  rank: integer("rank").primaryKey(),
  accountId: integer("account_id")
    .notNull()
    .references(() => Accounts.id),
  available: numeric("available", { precision: 38, scale: 0 }).notNull(),
  delegated: numeric("delegated", { precision: 38, scale: 0 }).notNull(),
  unbonding: numeric("unbonding", { precision: 38, scale: 0 }).notNull(),
  total: numeric("total", { precision: 38, scale: 0 }).notNull()
});

/** The accounts holding at least `minimum` uakt and less than the next group's. */
export interface HoldingGroup {
  minimum: string;
  accounts: number;
  amount: string;
}

/** How the AKT is spread over every account, as of the block `account_ranks` was computed at. */
export const AccountDistribution = cosmosSchema.table(
  "account_distribution",
  {
    id: integer("id").primaryKey(),
    height: bigint("height", { mode: "number" }).notNull(),
    time: timestamp("time", { withTimezone: true }).notNull(),
    groups: jsonb("groups").$type<HoldingGroup[]>().notNull()
  },
  t => [check("account_distribution_singleton_check", sql`${t.id} = 1`)]
);

/** The transactions of each closed UTC day; `fees` holds one coin per denom they paid in. */
export const TransactionDays = cosmosSchema.table("transaction_days", {
  day: date("day", { mode: "string" }).primaryKey(),
  transactionCount: integer("transaction_count").notNull(),
  failedCount: integer("failed_count").notNull(),
  gasUsed: bigint("gas_used", { mode: "number" }).notNull(),
  gasWanted: bigint("gas_wanted", { mode: "number" }).notNull(),
  fees: jsonb("fees").$type<FeeCoin[]>().notNull()
});

/** How many of a closed UTC day's transactions held a message of a type; one with several types counts for each of them. */
export const MessageTypeDays = cosmosSchema.table(
  "message_type_days",
  {
    day: date("day", { mode: "string" }).notNull(),
    typeId: integer("type_id")
      .notNull()
      .references(() => MessageTypes.id),
    transactionCount: integer("transaction_count").notNull(),
    failedCount: integer("failed_count").notNull()
  },
  t => [primaryKey({ columns: [t.day, t.typeId] })]
);

/** The accounts that signed a transaction on a UTC day, folded from the transactions once the day has closed. */
export const ActiveAccountDays = cosmosSchema.table(
  "active_account_days",
  {
    accountId: integer("account_id")
      .notNull()
      .references(() => Accounts.id),
    day: date("day", { mode: "string" }).notNull()
  },
  t => [primaryKey({ columns: [t.accountId, t.day] }), index("active_account_days_day_idx").using("brin", t.day)]
);

/** How many accounts were active in the 1, 7 and 30 days ending with a UTC day, and how many of that day's had never signed before. */
export const ActiveAccountCounts = cosmosSchema.table("active_account_counts", {
  day: date("day", { mode: "string" }).primaryKey(),
  daily: integer("daily").notNull(),
  weekly: integer("weekly").notNull(),
  monthly: integer("monthly").notNull(),
  firstSeen: integer("first_seen").notNull()
});

/** Consensus (hex) addresses interned to small ids, so a block's signatures are kept as integer arrays rather than 40-character strings. */
export const ConsensusAddresses = cosmosSchema.table(
  "consensus_addresses",
  {
    id: serial("id").primaryKey(),
    hexAddress: text("hex_address").notNull()
  },
  t => [uniqueIndex("consensus_addresses_hex_address_idx").on(t.hexAddress)]
);

/** The precommits of each committed height in the recent window only; the `signature-pruning` job deletes older heights. */
export const BlockSignatures = cosmosSchema.table("block_signatures", {
  height: bigint("height", { mode: "number" }).primaryKey(),
  signedValidatorIds: integer("signed_validator_ids").array().notNull(),
  nilValidatorIds: integer("nil_validator_ids").array().notNull(),
  missedValidatorIds: integer("missed_validator_ids").array().notNull(),
  unidentifiedMissedCount: integer("unidentified_missed_count").notNull()
});

export const akashSchema = pgSchema("akash");

export const deploymentCloseReason = akashSchema.enum("deployment_close_reason", ["close_message", "overdrawn", "close_event"]);

export const groupState = akashSchema.enum("group_state", ["open", "paused", "closed"]);

/** `active` means the bid was accepted and became a lease; bids are kept on close (unlike the legacy indexer) so the deployment timeline can tell winning bids from losing ones. */
export const bidState = akashSchema.enum("bid_state", ["open", "active", "closed"]);

export const deploymentEventType = akashSchema.enum("deployment_event_type", [
  "created",
  "deposited",
  "updated",
  "closed",
  "group_closed",
  "group_paused",
  "group_started",
  "bid_created",
  "bid_closed",
  "lease_created",
  "lease_closed",
  "lease_withdrawn"
]);

/**
 * Deployments carry denormalized resource totals (the sum over group resources of quantity × count)
 * and the escrow account state, so list endpoints read one row instead of joining three levels deep.
 * `balance`/`withdrawn_amount` are 18-decimal Dec values mirroring the on-chain escrow account;
 * `last_withdraw_height` is the on-chain settlement checkpoint. `last_processed_height` is the
 * indexer's replay watermark: blocks at or below it are duplicates and must not be re-applied, which
 * — like the balance ledger — makes correctness depend on indexing a deployment's messages in height
 * order from its creation (backfill from genesis, then sync). `leases_closed_height` is set while a
 * deployment stays open after all of its leases closed, to the last lease's close, which the legacy views report as its close.
 */
export const Deployments = akashSchema.table(
  "deployments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ownerAccountId: integer("owner_account_id")
      .notNull()
      .references(() => Accounts.id),
    dseq: numeric("dseq", { precision: 20, scale: 0 }).notNull(),
    denom: text("denom").notNull(),
    deposit: numeric("deposit", { precision: 38, scale: 0 }).notNull(),
    balance: numeric("balance", { precision: 38, scale: 18 }).notNull(),
    withdrawnAmount: numeric("withdrawn_amount", { precision: 38, scale: 18 }).notNull(),
    blockRate: numeric("block_rate", { precision: 38, scale: 18 }).notNull().default("0"),
    lastWithdrawHeight: bigint("last_withdraw_height", { mode: "number" }),
    lastProcessedHeight: bigint("last_processed_height", { mode: "number" }).notNull(),
    createdHeight: bigint("created_height", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    closedHeight: bigint("closed_height", { mode: "number" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: deploymentCloseReason("close_reason"),
    leasesClosedHeight: bigint("leases_closed_height", { mode: "number" }),
    cpuUnits: bigint("cpu_units", { mode: "number" }).notNull(),
    gpuUnits: bigint("gpu_units", { mode: "number" }).notNull(),
    memoryBytes: bigint("memory_bytes", { mode: "number" }).notNull(),
    ephemeralStorageBytes: bigint("ephemeral_storage_bytes", { mode: "number" }).notNull(),
    persistentStorageBytes: bigint("persistent_storage_bytes", { mode: "number" }).notNull()
  },
  t => [
    uniqueIndex("deployments_owner_dseq_idx").on(t.ownerAccountId, t.dseq),
    index("deployments_owner_created_idx").on(t.ownerAccountId, t.createdHeight),
    index("deployments_owner_open_idx")
      .on(t.ownerAccountId, t.createdHeight)
      .where(sql`${t.closedHeight} IS NULL`),
    index("deployments_created_height_idx").on(t.createdHeight),
    index("deployments_dseq_text_owner_idx").on(sql`(${t.dseq}::text)`, t.ownerAccountId),
    index("deployments_owner_legacy_open_idx")
      .on(t.ownerAccountId, t.createdHeight)
      .where(sql`(COALESCE(${t.closedHeight}, ${t.leasesClosedHeight}))::integer IS NULL`)
  ]
);

export const DeploymentGroups = akashSchema.table(
  "deployment_groups",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    deploymentId: bigint("deployment_id", { mode: "number" })
      .notNull()
      .references(() => Deployments.id),
    gseq: integer("gseq").notNull(),
    state: groupState("state").notNull().default("open"),
    closedHeight: bigint("closed_height", { mode: "number" })
  },
  t => [uniqueIndex("deployment_groups_deployment_gseq_idx").on(t.deploymentId, t.gseq)]
);

/** Immutable spec rows; `idx` is the resource's position in the on-chain GroupSpec resources array. */
export const DeploymentGroupResources = akashSchema.table(
  "deployment_group_resources",
  {
    deploymentGroupId: bigint("deployment_group_id", { mode: "number" })
      .notNull()
      .references(() => DeploymentGroups.id),
    idx: integer("idx").notNull(),
    count: integer("count").notNull(),
    cpuUnits: bigint("cpu_units", { mode: "number" }).notNull(),
    gpuUnits: bigint("gpu_units", { mode: "number" }).notNull(),
    gpuVendor: text("gpu_vendor"),
    gpuModel: text("gpu_model"),
    memoryBytes: bigint("memory_bytes", { mode: "number" }).notNull(),
    ephemeralStorageBytes: bigint("ephemeral_storage_bytes", { mode: "number" }).notNull(),
    persistentStorageBytes: bigint("persistent_storage_bytes", { mode: "number" }).notNull(),
    price: numeric("price", { precision: 38, scale: 18 }).notNull(),
    priceDenom: text("price_denom").notNull()
  },
  t => [primaryKey({ columns: [t.deploymentGroupId, t.idx] })]
);

export const Bids = akashSchema.table(
  "bids",
  {
    deploymentId: bigint("deployment_id", { mode: "number" })
      .notNull()
      .references(() => Deployments.id),
    gseq: integer("gseq").notNull(),
    oseq: integer("oseq").notNull(),
    bseq: integer("bseq").notNull().default(0),
    providerAccountId: integer("provider_account_id")
      .notNull()
      .references(() => Accounts.id),
    price: numeric("price", { precision: 38, scale: 18 }).notNull(),
    denom: text("denom").notNull(),
    state: bidState("state").notNull().default("open"),
    createdHeight: bigint("created_height", { mode: "number" }).notNull(),
    closedHeight: bigint("closed_height", { mode: "number" }),
    closedBySettlement: boolean("closed_by_settlement").notNull().default(false)
  },
  t => [primaryKey({ columns: [t.deploymentId, t.gseq, t.oseq, t.bseq, t.providerAccountId] })]
);

/**
 * Leases carry the same denormalized resource totals as deployments (their group's quantity × count sums)
 * so the per-block active-resource aggregation never joins group resources. `balance` is the accrued-but-
 * unwithdrawn earnings mirroring the on-chain payment balance (payouts truncate to whole units and the
 * fraction is refunded to the deployment on close); `predicted_closed_height` is the height at which the
 * escrow balance runs out at the current block rate, recomputed on every balance- or rate-changing
 * message, mirroring the legacy indexer's formulas.
 */
export const Leases = akashSchema.table(
  "leases",
  {
    deploymentId: bigint("deployment_id", { mode: "number" })
      .notNull()
      .references(() => Deployments.id),
    deploymentGroupId: bigint("deployment_group_id", { mode: "number" })
      .notNull()
      .references(() => DeploymentGroups.id),
    gseq: integer("gseq").notNull(),
    oseq: integer("oseq").notNull(),
    bseq: integer("bseq").notNull().default(0),
    providerAccountId: integer("provider_account_id")
      .notNull()
      .references(() => Accounts.id),
    price: numeric("price", { precision: 38, scale: 18 }).notNull(),
    denom: text("denom").notNull(),
    balance: numeric("balance", { precision: 38, scale: 18 }).notNull().default("0"),
    withdrawnAmount: numeric("withdrawn_amount", { precision: 38, scale: 18 }).notNull().default("0"),
    unsettledAmount: numeric("unsettled_amount", { precision: 38, scale: 18 }).notNull().default("0"),
    paymentLeftOpen: boolean("payment_left_open").notNull().default(false),
    predictedClosedHeight: numeric("predicted_closed_height", { precision: 30, scale: 0 }).notNull(),
    createdHeight: bigint("created_height", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    closedHeight: bigint("closed_height", { mode: "number" }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedBySettlement: boolean("closed_by_settlement").notNull().default(false),
    cpuUnits: bigint("cpu_units", { mode: "number" }).notNull(),
    gpuUnits: bigint("gpu_units", { mode: "number" }).notNull(),
    memoryBytes: bigint("memory_bytes", { mode: "number" }).notNull(),
    ephemeralStorageBytes: bigint("ephemeral_storage_bytes", { mode: "number" }).notNull(),
    persistentStorageBytes: bigint("persistent_storage_bytes", { mode: "number" }).notNull()
  },
  t => [
    primaryKey({ columns: [t.deploymentId, t.gseq, t.oseq, t.bseq, t.providerAccountId] }),
    index("leases_provider_idx").on(t.providerAccountId, t.closedHeight, t.createdHeight),
    index("leases_open_idx")
      .on(t.deploymentId)
      .where(sql`${t.closedHeight} IS NULL`),
    index("leases_closed_by_settlement_idx")
      .on(t.deploymentId)
      .where(sql`${t.closedBySettlement}`),
    index("leases_provider_created_covering_idx").on(
      t.providerAccountId,
      t.createdHeight,
      t.closedHeight,
      t.predictedClosedHeight,
      t.deploymentId,
      t.gseq,
      t.oseq,
      t.bseq
    ),
    index("leases_closed_height_idx").on(t.closedHeight)
  ]
);

/**
 * Typed per-deployment timeline replacing the legacy relatedMessages join. Every lifecycle change is
 * stored, including withdrawals and losing bids — the legacy history view is a read-side filter, not a
 * write-side decision. `ordinal` is the deterministic position of the deployment's events within the
 * block, so re-committing a block conflicts instead of duplicating. `tx_index`/`msg_index` are null for
 * events derived outside a message (e.g. close-event fallbacks); the tx hash comes from joining
 * `cosmos.transactions`.
 */
export const DeploymentEvents = akashSchema.table(
  "deployment_events",
  {
    deploymentId: bigint("deployment_id", { mode: "number" })
      .notNull()
      .references(() => Deployments.id),
    height: bigint("height", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    txIndex: integer("tx_index"),
    msgIndex: integer("msg_index"),
    type: deploymentEventType("type").notNull(),
    details: jsonb("details")
  },
  t => [
    primaryKey({ columns: [t.deploymentId, t.height, t.ordinal] }),
    index("deployment_events_lease_created_idx")
      .on(t.height, t.txIndex, t.msgIndex, t.deploymentId)
      .where(sql`${t.type} = 'lease_created'`)
  ]
);

/**
 * The deployments that took a lease through a `MsgCreateLease` transaction with a non-empty, indexable memo, and the last height
 * they did, folded in by the `lease-memo-deployments` job up to its `indexer_state` stream so a revenue read never scans the memo index.
 */
export const LeaseMemoDeployments = akashSchema.table(
  "lease_memo_deployments",
  {
    memo: text("memo").notNull(),
    deploymentId: bigint("deployment_id", { mode: "number" }).notNull(),
    lastLeaseHeight: bigint("last_lease_height", { mode: "number" }).notNull()
  },
  t => [primaryKey({ columns: [t.memo, t.deploymentId] })]
);

/**
 * Current on-chain provider state, one row per owner — mirroring `akash query provider list`.
 * A provider that deletes and re-registers reuses its row: create resets `created_height` and
 * clears `updated_height`/`deleted_height`, so the original registration height is not kept.
 * Attributes are the full replace-on-update set from MsgCreate/MsgUpdateProvider.
 * `last_processed_height` is the replay watermark (same semantics as deployments).
 */
export const Providers = akashSchema.table("providers", {
  ownerAccountId: integer("owner_account_id")
    .primaryKey()
    .references(() => Accounts.id),
  hostUri: text("host_uri").notNull(),
  email: text("email"),
  website: text("website"),
  attributes: jsonb("attributes").$type<ProviderAttribute[]>().notNull(),
  lastProcessedHeight: bigint("last_processed_height", { mode: "number" }).notNull(),
  createdHeight: bigint("created_height", { mode: "number" }).notNull(),
  updatedHeight: bigint("updated_height", { mode: "number" }),
  deletedHeight: bigint("deleted_height", { mode: "number" })
});

/**
 * Audited provider attributes, one row per (owner, auditor, key) — mirroring the x/audit store.
 * Keyed by account rather than the providers row because x/audit never consults x/provider:
 * signatures survive provider deletion and can precede registration. MsgSignProviderAttributes
 * merges per-key; MsgDeleteProviderAttributes deletes the given keys, or all of the auditor's
 * keys when none are given. `height` is the per-row replay guard: signs only apply at or above
 * it and deletes only remove rows written at or below the deleting block.
 */
export const ProviderAuditSignatures = akashSchema.table(
  "provider_audit_signatures",
  {
    ownerAccountId: integer("owner_account_id")
      .notNull()
      .references(() => Accounts.id),
    auditorAccountId: integer("auditor_account_id")
      .notNull()
      .references(() => Accounts.id),
    key: text("key").notNull(),
    value: text("value").notNull(),
    height: bigint("height", { mode: "number" }).notNull()
  },
  t => [primaryKey({ columns: [t.ownerAccountId, t.auditorAccountId, t.key] })]
);

export const bmeMintStatus = akashSchema.enum("bme_mint_status", [
  "mint_status_unspecified",
  "mint_status_healthy",
  "mint_status_warning",
  "mint_status_halt_cr",
  "mint_status_halt_oracle"
]);

/**
 * One row per executed BME burn/mint, keyed by the full on-chain LedgerRecordID. `record_height` is
 * the record's creation height from the id and can precede `height`, the block whose EndBlocker
 * executed it (pending records execute later). Amounts are the exact u-denom integers from the
 * event; prices keep the chain's 18-decimal Dec precision. Denoms are stored raw (uakt/uact/ibc/...).
 */
export const BmeLedgerRecords = akashSchema.table(
  "bme_ledger_records",
  {
    denom: text("denom").notNull(),
    toDenom: text("to_denom").notNull(),
    source: text("source").notNull(),
    recordHeight: bigint("record_height", { mode: "number" }).notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index"),
    burnedFromAccountId: integer("burned_from_account_id")
      .notNull()
      .references(() => Accounts.id),
    mintedToAccountId: integer("minted_to_account_id")
      .notNull()
      .references(() => Accounts.id),
    burnedDenom: text("burned_denom"),
    burnedAmount: numeric("burned_amount", { precision: 38, scale: 0 }).notNull().default("0"),
    burnedPrice: numeric("burned_price", { precision: 38, scale: 18 }),
    mintedDenom: text("minted_denom"),
    mintedAmount: numeric("minted_amount", { precision: 38, scale: 0 }).notNull().default("0"),
    mintedPrice: numeric("minted_price", { precision: 38, scale: 18 }),
    spreadDenom: text("spread_denom"),
    spreadAmount: numeric("spread_amount", { precision: 38, scale: 0 }),
    remintCreditIssuedAmount: numeric("remint_credit_issued_amount", { precision: 38, scale: 0 }),
    remintCreditAccruedAmount: numeric("remint_credit_accrued_amount", { precision: 38, scale: 0 })
  },
  t => [
    primaryKey({ columns: [t.recordHeight, t.sequence, t.denom, t.toDenom, t.source] }),
    index("bme_ledger_records_height_idx").on(t.height),
    index("bme_ledger_records_burned_denom_height_idx").on(t.burnedDenom, t.height),
    index("bme_ledger_records_minted_to_denom_height_idx").on(t.mintedToAccountId, t.mintedDenom, t.height)
  ]
);

/**
 * BME circuit-breaker transitions. `ordinal` is the event's deterministic position among the block's
 * BME events, so re-committing a block conflicts instead of duplicating.
 */
export const BmeStatusChanges = akashSchema.table(
  "bme_status_changes",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    ordinal: integer("ordinal").notNull(),
    previousStatus: bmeMintStatus("previous_status").notNull(),
    newStatus: bmeMintStatus("new_status").notNull(),
    collateralRatio: numeric("collateral_ratio", { precision: 38, scale: 18 }).notNull()
  },
  t => [primaryKey({ columns: [t.height, t.ordinal] })]
);

/**
 * Canceled BME ledger records, parsed from EventLedgerRecordCanceled — the legacy indexer kept these
 * only as raw staging rows. Same natural key as executed records; a canceled record has no supply
 * impact, so no amounts land in `bme_ledger_records`.
 */
export const BmeCanceledRecords = akashSchema.table(
  "bme_canceled_records",
  {
    denom: text("denom").notNull(),
    toDenom: text("to_denom").notNull(),
    source: text("source").notNull(),
    recordHeight: bigint("record_height", { mode: "number" }).notNull(),
    sequence: bigint("sequence", { mode: "number" }).notNull(),
    height: bigint("height", { mode: "number" }).notNull(),
    txIndex: integer("tx_index"),
    cancelReason: text("cancel_reason").notNull(),
    ownerAccountId: integer("owner_account_id")
      .notNull()
      .references(() => Accounts.id),
    toAccountId: integer("to_account_id")
      .notNull()
      .references(() => Accounts.id),
    coinsToBurnDenom: text("coins_to_burn_denom"),
    coinsToBurnAmount: numeric("coins_to_burn_amount", { precision: 38, scale: 0 }),
    denomToMint: text("denom_to_mint").notNull()
  },
  t => [primaryKey({ columns: [t.recordHeight, t.sequence, t.denom, t.toDenom, t.source] }), index("bme_canceled_records_height_idx").on(t.height)]
);

/** The BME supply totals after each block that changed them, so the totals at any height are the latest row at or below it; outstanding uact is minted less burned. */
export const BmeSupplyTotals = akashSchema.table("bme_supply_totals", {
  height: bigint("height", { mode: "number" }).primaryKey(),
  vaultUakt: numeric("vault_uakt", { precision: 38, scale: 0 }).notNull(),
  totalUaktBurnedForUact: numeric("total_uakt_burned_for_uact", { precision: 38, scale: 0 }).notNull(),
  totalUactMinted: numeric("total_uact_minted", { precision: 38, scale: 0 }).notNull(),
  totalUactBurnedForUakt: numeric("total_uact_burned_for_uakt", { precision: 38, scale: 0 }).notNull(),
  totalUaktReminted: numeric("total_uakt_reminted", { precision: 38, scale: 0 }).notNull()
});

export const sinkTransferStatus = akashSchema.enum("sink_transfer_status", ["pending", "minted", "voided", "refund_pending", "refunded"]);

/**
 * One row per x/sink transfer to Solana, keyed by the creation height and per-block sequence of its chain id.
 * `last_change_height` and `last_change_ordinal` name the last event folded into the row, so committing a block again skips what the row already carries.
 */
export const SinkTransfers = akashSchema.table(
  "sink_transfers",
  {
    height: bigint("height", { mode: "number" }).notNull(),
    sequence: integer("sequence").notNull(),
    ownerAccountId: integer("owner_account_id")
      .notNull()
      .references(() => Accounts.id),
    recipient: text("recipient").notNull(),
    amount: numeric("amount", { precision: 38, scale: 0 }).notNull(),
    status: sinkTransferStatus("status").notNull(),
    hasVoidOrder: boolean("has_void_order").notNull().default(false),
    statusHeight: bigint("status_height", { mode: "number" }).notNull(),
    lastChangeHeight: bigint("last_change_height", { mode: "number" }).notNull(),
    lastChangeOrdinal: integer("last_change_ordinal").notNull()
  },
  t => [
    primaryKey({ columns: [t.height, t.sequence] }),
    index("sink_transfers_owner_account_id_idx").on(t.ownerAccountId),
    index("sink_transfers_amount_idx").on(t.amount)
  ]
);

/** The absolute x/sink totals after each block that changed them, so the totals at any height are the latest row at or below it. */
export const SinkTotalsSnapshots = akashSchema.table("sink_totals_snapshots", {
  height: bigint("height", { mode: "number" }).primaryKey(),
  pendingAmount: numeric("pending_amount", { precision: 38, scale: 0 }).notNull(),
  pendingCount: integer("pending_count").notNull(),
  mintedAmount: numeric("minted_amount", { precision: 38, scale: 0 }).notNull(),
  mintedCount: integer("minted_count").notNull(),
  voidedAmount: numeric("voided_amount", { precision: 38, scale: 0 }).notNull(),
  voidedCount: integer("voided_count").notNull(),
  refundPendingAmount: numeric("refund_pending_amount", { precision: 38, scale: 0 }).notNull(),
  refundPendingCount: integer("refund_pending_count").notNull(),
  refundedAmount: numeric("refunded_amount", { precision: 38, scale: 0 }).notNull(),
  refundedCount: integer("refunded_count").notNull()
});

/**
 * The BME upgrade's deferred uakt→uact conversion queue, mirroring the chain's
 * `pendingDenomMigrations`: seeded at the upgrade block with every open uakt deployment in the
 * chain's drain order — lexicographic owner address, then dseq — and consumed at up to 50 rows per
 * eligible block, exactly as the deployment EndBlocker drains it. `converted_at_height` marks a
 * consumed slot even when the deployment closed before its turn (the chain converts nothing for
 * those but still spends a slot on them, which shifts every later deployment's conversion block).
 */
export const ActMigrationQueue = akashSchema.table("act_migration_queue", {
  position: integer("position").primaryKey(),
  deploymentId: bigint("deployment_id", { mode: "number" })
    .notNull()
    .references(() => Deployments.id),
  convertedAtHeight: bigint("converted_at_height", { mode: "number" })
});

/**
 * Singleton tracker for the AKT/USD oracle price the drain uses: the chain's deployment EndBlocker
 * reads the aggregated price stored at the previous block's oracle EndBlocker, so each drain block
 * converts at the latest `EventPriceData` from strictly earlier blocks. Prices are not otherwise
 * persisted, and a restart mid-drain must not lose the last one seen.
 */
export const ActMigrationState = akashSchema.table(
  "act_migration_state",
  {
    id: integer("id").primaryKey(),
    lastAktUsdPrice: numeric("last_akt_usd_price", { precision: 38, scale: 18 }),
    lastPriceHeight: bigint("last_price_height", { mode: "number" })
  },
  t => [check("act_migration_state_singleton_check", sql`${t.id} = 1`)]
);

/**
 * Singleton current network state, maintained incrementally inside the per-block transaction so
 * dashboards read one row instead of scanning leases. `last_aggregated_height` is the replay
 * watermark: blocks at or below it are duplicates and must not be re-applied. Like the legacy
 * dashboard, a lease counts as active while it is open and its predicted close height is above the
 * block, and spend accrues every block by the summed price of the active leases (`active_*_rate`).
 */
export const NetworkState = akashSchema.table(
  "network_state",
  {
    id: integer("id").primaryKey(),
    lastAggregatedHeight: bigint("last_aggregated_height", { mode: "number" }).notNull(),
    lastAggregatedAt: timestamp("last_aggregated_at", { withTimezone: true }).notNull(),
    activeLeaseCount: integer("active_lease_count").notNull().default(0),
    totalLeaseCount: bigint("total_lease_count", { mode: "number" }).notNull().default(0),
    totalTxCount: bigint("total_tx_count", { mode: "number" }).notNull().default(0),
    activeProviderCount: integer("active_provider_count").notNull().default(0),
    activeCpuUnits: bigint("active_cpu_units", { mode: "number" }).notNull().default(0),
    activeGpuUnits: bigint("active_gpu_units", { mode: "number" }).notNull().default(0),
    activeMemoryBytes: bigint("active_memory_bytes", { mode: "number" }).notNull().default(0),
    activeEphemeralStorageBytes: bigint("active_ephemeral_storage_bytes", { mode: "number" }).notNull().default(0),
    activePersistentStorageBytes: bigint("active_persistent_storage_bytes", { mode: "number" }).notNull().default(0),
    totalUaktSpent: numeric("total_uakt_spent", { precision: 38, scale: 18 }).notNull().default("0"),
    totalUusdcSpent: numeric("total_uusdc_spent", { precision: 38, scale: 18 }).notNull().default("0"),
    totalUactSpent: numeric("total_uact_spent", { precision: 38, scale: 18 }).notNull().default("0"),
    activeUaktRate: numeric("active_uakt_rate", { precision: 38, scale: 18 }).notNull().default("0"),
    activeUusdcRate: numeric("active_uusdc_rate", { precision: 38, scale: 18 }).notNull().default("0"),
    activeUactRate: numeric("active_uact_rate", { precision: 38, scale: 18 }).notNull().default("0")
  },
  t => [check("network_state_singleton_check", sql`${t.id} = 1`)]
);

/** The active leases' contribution filed under their predicted close height, so the aggregates drop them at that height even when no event happens there. */
export const NetworkLeaseExpiries = akashSchema.table("network_lease_expiries", {
  height: numeric("height", { precision: 30, scale: 0 }).primaryKey(),
  leaseCount: integer("lease_count").notNull().default(0),
  cpuUnits: bigint("cpu_units", { mode: "number" }).notNull().default(0),
  gpuUnits: bigint("gpu_units", { mode: "number" }).notNull().default(0),
  memoryBytes: bigint("memory_bytes", { mode: "number" }).notNull().default(0),
  ephemeralStorageBytes: bigint("ephemeral_storage_bytes", { mode: "number" }).notNull().default(0),
  persistentStorageBytes: bigint("persistent_storage_bytes", { mode: "number" }).notNull().default(0),
  uaktRate: numeric("uakt_rate", { precision: 38, scale: 18 }).notNull().default("0"),
  uusdcRate: numeric("uusdc_rate", { precision: 38, scale: 18 }).notNull().default("0"),
  uactRate: numeric("uact_rate", { precision: 38, scale: 18 }).notNull().default("0")
});

/** The network totals as of each block of the last few days and of the newest aggregated block, for comparisons against a day or two earlier; day closes stay in the rollups. */
export const NetworkBlockTotals = akashSchema.table("network_block_totals", {
  height: bigint("height", { mode: "number" }).primaryKey(),
  datetime: timestamp("datetime", { withTimezone: true }).notNull(),
  activeLeaseCount: integer("active_lease_count").notNull(),
  totalLeaseCount: bigint("total_lease_count", { mode: "number" }).notNull(),
  totalTxCount: bigint("total_tx_count", { mode: "number" }).notNull(),
  activeCpuUnits: bigint("active_cpu_units", { mode: "number" }).notNull(),
  activeGpuUnits: bigint("active_gpu_units", { mode: "number" }).notNull(),
  activeMemoryBytes: bigint("active_memory_bytes", { mode: "number" }).notNull(),
  activeEphemeralStorageBytes: bigint("active_ephemeral_storage_bytes", { mode: "number" }).notNull(),
  activePersistentStorageBytes: bigint("active_persistent_storage_bytes", { mode: "number" }).notNull(),
  totalUaktSpent: numeric("total_uakt_spent", { precision: 38, scale: 18 }).notNull(),
  totalUusdcSpent: numeric("total_uusdc_spent", { precision: 38, scale: 18 }).notNull(),
  totalUactSpent: numeric("total_uact_spent", { precision: 38, scale: 18 }).notNull()
});

/**
 * Append-only daily network rollup, one row per UTC day that had blocks, written atomically with the
 * first block of the following day. Rows carry both close-of-day cumulatives and per-day deltas in
 * native denoms; `daily_usd_spent` is filled at day close (or restated later) from `daily_prices`,
 * with `akt_price_used` marking which price the USD was computed with — a price restatement therefore
 * updates exactly the affected day's row. Cumulative USD is deliberately not stored: it is a window
 * SUM over this table on read, so restatements never cascade.
 */
export const NetworkRollups = akashSchema.table(
  "network_rollups",
  {
    date: date("date", { mode: "string" }).primaryKey(),
    closeHeight: bigint("close_height", { mode: "number" }).notNull(),
    closeAt: timestamp("close_at", { withTimezone: true }).notNull(),
    activeLeaseCount: integer("active_lease_count").notNull(),
    totalLeaseCount: bigint("total_lease_count", { mode: "number" }).notNull(),
    totalTxCount: bigint("total_tx_count", { mode: "number" }).notNull().default(0),
    dailyLeaseCount: integer("daily_lease_count").notNull(),
    activeProviderCount: integer("active_provider_count").notNull(),
    activeCpuUnits: bigint("active_cpu_units", { mode: "number" }).notNull(),
    activeGpuUnits: bigint("active_gpu_units", { mode: "number" }).notNull(),
    activeMemoryBytes: bigint("active_memory_bytes", { mode: "number" }).notNull(),
    activeEphemeralStorageBytes: bigint("active_ephemeral_storage_bytes", { mode: "number" }).notNull(),
    activePersistentStorageBytes: bigint("active_persistent_storage_bytes", { mode: "number" }).notNull(),
    totalUaktSpent: numeric("total_uakt_spent", { precision: 38, scale: 18 }).notNull(),
    totalUusdcSpent: numeric("total_uusdc_spent", { precision: 38, scale: 18 }).notNull(),
    totalUactSpent: numeric("total_uact_spent", { precision: 38, scale: 18 }).notNull(),
    dailyUaktSpent: numeric("daily_uakt_spent", { precision: 38, scale: 18 }).notNull(),
    dailyUusdcSpent: numeric("daily_uusdc_spent", { precision: 38, scale: 18 }).notNull(),
    dailyUactSpent: numeric("daily_uact_spent", { precision: 38, scale: 18 }).notNull(),
    dailyUsdSpent: numeric("daily_usd_spent", { precision: 38, scale: 18 }),
    aktPriceUsed: numeric("akt_price_used", { precision: 38, scale: 18 }),
    usdComputedAt: timestamp("usd_computed_at", { withTimezone: true })
  },
  t => [uniqueIndex("network_rollups_close_height_idx").on(t.closeHeight)]
);

/**
 * Daily close prices in USD per whole token, populated by the jobs role (CON-807). Rollup USD values
 * are recomputed for exactly the days whose price differs from the `akt_price_used` they were
 * computed with, so this table is the single source of truth for restatements.
 */
export const DailyPrices = akashSchema.table(
  "daily_prices",
  {
    date: date("date", { mode: "string" }).notNull(),
    denom: text("denom").notNull(),
    price: numeric("price", { precision: 38, scale: 18 }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [primaryKey({ columns: [t.date, t.denom] })]
);

export const gpuPriceKind = akashSchema.enum("gpu_price_kind", ["lease", "bid"]);

/** The UTC days the `gpu-prices` job has folded into `gpu_daily_prices`, with the AKT close it converted their uakt prices at, so a day whose close moves later is folded again. */
export const GpuPriceFoldedDays = akashSchema.table("gpu_price_folded_days", {
  date: date("date", { mode: "string" }).primaryKey(),
  aktPriceUsed: numeric("akt_price_used", { precision: 38, scale: 18 })
});

/**
 * Per UTC day, the prices of the orders priced for a single gpu model, in USD per gpu per hour: the leases created that day (`lease`)
 * and every bid placed that day, losing ones included (`bid`). `gpu` is the `vendor/model[/ram/<ram>][/interface/<interface>]` the bid offered, or the order requested.
 */
export const GpuDailyPrices = akashSchema.table(
  "gpu_daily_prices",
  {
    gpu: text("gpu").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    kind: gpuPriceKind("kind").notNull(),
    vendor: text("vendor").notNull(),
    model: text("model").notNull(),
    ram: text("ram"),
    interface: text("interface"),
    count: integer("count").notNull(),
    gpuUnits: bigint("gpu_units", { mode: "number" }).notNull(),
    min: doublePrecision("min").notNull(),
    p25: doublePrecision("p25").notNull(),
    median: doublePrecision("median").notNull(),
    p75: doublePrecision("p75").notNull(),
    max: doublePrecision("max").notNull(),
    weightedAverage: doublePrecision("weighted_average").notNull()
  },
  t => [primaryKey({ columns: [t.gpu, t.date, t.kind] }), index("gpu_daily_prices_date_idx").on(t.date)]
);
