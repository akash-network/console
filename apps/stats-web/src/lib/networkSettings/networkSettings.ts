import { tokenLabel } from "@/lib/coins/coins";
import { isCoin, isRecord } from "@/lib/messageData/messageData";
import type { SummaryPart } from "@/lib/messageSummary/messageSummary";
import { messageTypeLabel } from "@/lib/messageTypes/messageTypes";
import { formatBytes } from "@/lib/statsFormat/statsFormat";
import type { NetworkInfo } from "@/services/explorer-api/explorer-api.service";

export interface NetworkSetting {
  label: string;
  /** The chain's own name for it, as its documentation and proposals write it. */
  field: string;
  value: SummaryPart[];
}

export interface SettingGroup {
  title: string;
  settings: NetworkSetting[];
}

type ValueFormat = "basisPoints" | "percent" | "bytes" | "optionalLimit" | "token";

interface SettingDescription {
  label: string;
  format?: ValueFormat;
  /** The chain leaves out what is off, zero or empty, so this is what to say then. */
  whenLeftOut?: string;
}

const GROUPS: Array<{ title: string; modules: string[] }> = [
  { title: "Staking", modules: ["staking"] },
  { title: "Validators that miss or cheat", modules: ["slashing"] },
  { title: "New AKT", modules: ["mint"] },
  { title: "Sharing of rewards", modules: ["distribution"] },
  { title: "Governance", modules: ["gov"] },
  { title: "Marketplace", modules: ["deployment", "market"] },
  { title: "Exchange of AKT and ACT", modules: ["bme"] },
  { title: "Prices", modules: ["oracle"] },
  { title: "Move to Solana", modules: ["sink"] },
  { title: "Blocks", modules: ["consensus"] },
  { title: "Accounts and contracts", modules: ["bank", "hold", "wasm"] }
];

const DESCRIPTIONS: Record<string, SettingDescription> = {
  "staking.unbonding_time": { label: "Time to unstake" },
  "staking.max_validators": { label: "Most active validators" },
  "staking.min_commission_rate": { label: "Lowest commission" },
  "staking.max_entries": { label: "Most unstakings at once from one validator" },
  "staking.historical_entries": { label: "Blocks kept for other chains to check" },
  "staking.bond_denom": { label: "Token to stake", format: "token" },

  "slashing.signed_blocks_window": { label: "Latest blocks looked at" },
  "slashing.min_signed_per_window": { label: "Share of them to sign" },
  "slashing.downtime_jail_duration": { label: "Time in jail for missing more" },
  "slashing.slash_fraction_downtime": { label: "Stake lost for missing more" },
  "slashing.slash_fraction_double_sign": { label: "Stake lost for signing two blocks at one height" },

  "mint.inflation_max": { label: "Highest inflation" },
  "mint.inflation_min": { label: "Lowest inflation" },
  "mint.inflation_rate_change": { label: "Most inflation can change in a year" },
  "mint.goal_bonded": { label: "Share of AKT it aims to have staked" },
  "mint.blocks_per_year": { label: "Blocks expected in a year" },
  "mint.mint_denom": { label: "Token made", format: "token" },

  "distribution.community_tax": { label: "Share that goes to the community pool" },
  "distribution.withdraw_addr_enabled": { label: "Rewards can be paid to another account", whenLeftOut: "No" },
  "distribution.base_proposer_reward": { label: "Base reward for proposing a block, no longer used" },
  "distribution.bonus_proposer_reward": { label: "Bonus for proposing a block, no longer used" },

  "gov.min_deposit": { label: "Deposit to start the vote" },
  "gov.min_initial_deposit_ratio": { label: "Share of it due with the proposal" },
  "gov.min_deposit_ratio": { label: "Smallest deposit, as a share of it" },
  "gov.max_deposit_period": { label: "Time to collect the deposit" },
  "gov.voting_period": { label: "Time to vote" },
  "gov.quorum": { label: "Share of the stake that has to vote" },
  "gov.threshold": { label: "Yes votes to pass" },
  "gov.veto_threshold": { label: "No with veto votes to block" },
  "gov.expedited_min_deposit": { label: "Deposit for an expedited vote" },
  "gov.expedited_voting_period": { label: "Time to vote when expedited" },
  "gov.expedited_threshold": { label: "Yes votes to pass when expedited" },
  "gov.burn_vote_quorum": { label: "Deposit burned when too few vote", whenLeftOut: "No" },
  "gov.burn_vote_veto": { label: "Deposit burned after a veto", whenLeftOut: "No" },
  "gov.burn_proposal_deposit_prevote": { label: "Deposit burned when the vote never starts", whenLeftOut: "No" },
  "gov.proposal_cancel_ratio": { label: "Share of the deposit lost by cancelling" },
  "gov.proposal_cancel_dest": { label: "Where that share goes", whenLeftOut: "Burned" },

  "deployment.min_deposits": { label: "Deposit for a deployment" },
  "market.bid_min_deposits": { label: "Deposit for a bid" },
  "market.bid_min_deposit": { label: "Deposit for a bid, no longer used" },
  "market.order_max_bids": { label: "Most bids on an order" },
  "market.min_reclamation_window": { label: "Shortest notice before a provider takes resources back" },
  "market.max_reclamation_window": { label: "Longest notice before a provider takes resources back" },

  "bme.min_mint": { label: "Least ACT to make at once" },
  "bme.mint_spread_bps": { label: "Spread when ACT is made", format: "basisPoints" },
  "bme.settle_spread_bps": { label: "Spread when providers are paid", format: "basisPoints", whenLeftOut: "0%" },
  "bme.min_epoch_blocks": { label: "Fewest blocks between exchanges" },
  "bme.circuit_breaker_warn_threshold": { label: "Collateral ratio that gives a warning", format: "basisPoints" },
  "bme.circuit_breaker_halt_threshold": { label: "Collateral ratio that stops new ACT", format: "basisPoints" },
  "bme.epoch_blocks_backoff_percent": { label: "Longer wait for each step below the warning", format: "percent" },
  "bme.max_endblocker_records": { label: "Most exchanges in a block" },
  "bme.max_pending_attempts": { label: "Tries before an exchange is cancelled" },
  "bme.act_dest": { label: "Accounts that ACT can be moved to" },

  "oracle.sources": { label: "Contracts that report prices" },
  "oracle.min_price_sources": { label: "Fewest sources for a price" },
  "oracle.max_price_staleness_period": { label: "Oldest usable price" },
  "oracle.max_price_deviation_bps": { label: "Most that sources may differ", format: "basisPoints" },
  "oracle.max_future_time_drift": { label: "Furthest a price may be ahead in time" },
  "oracle.twap_window": { label: "Time the price is averaged over" },
  "oracle.price_retention": { label: "Time prices are kept" },
  "oracle.prune_epoch": { label: "Old prices are removed every" },
  "oracle.max_prune_per_epoch": { label: "Most prices removed at once" },

  "sink.enabled": { label: "Open to move AKT to Solana", whenLeftOut: "No" },
  "sink.refunds_enabled": { label: "Refunds are open", whenLeftOut: "No" },
  "sink.min_amount_per_transfer": { label: "Least to move at once" },
  "sink.max_amount_per_transfer": { label: "Most to move at once" },
  "sink.max_epoch_amount_per_account": { label: "Most for an account in a period" },
  "sink.max_transfer_amount_per_epoch": { label: "Most for everyone in a period" },
  "sink.max_epoch_refund": { label: "Most refunded in a period" },
  "sink.reporters": { label: "Accounts that report what happened on Solana" },
  "sink.reporters_threshold": { label: "Share of them that has to agree" },
  "sink.reporter_challenge_period": { label: "Time to challenge a report" },
  "sink.pause_guardian": { label: "Account that can pause it", whenLeftOut: "None" },

  "consensus.block.max_bytes": { label: "Largest block", format: "bytes" },
  "consensus.block.max_gas": { label: "Most gas in a block", format: "optionalLimit" },
  "consensus.evidence.max_age_duration": { label: "Time to report a double signing" },
  "consensus.evidence.max_age_num_blocks": { label: "Blocks to report a double signing" },
  "consensus.evidence.max_bytes": { label: "Most evidence in a block", format: "bytes" },
  "consensus.validator.pub_key_types": { label: "Kinds of validator keys" },

  "bank.default_send_enabled": { label: "Tokens can be sent unless set otherwise", whenLeftOut: "No" },
  "hold.allowed_msgs": { label: "What a frozen wallet can still do", whenLeftOut: "Nothing" },
  "wasm.blocked_addresses": { label: "Accounts closed to contracts", whenLeftOut: "None" }
};

const DURATION_UNITS = [
  { unit: "day", seconds: 86_400 },
  { unit: "hour", seconds: 3600 },
  { unit: "minute", seconds: 60 }
];

/** Every setting the chain reports, described or not, so that one added by an upgrade shows up by itself. */
export function toSettingGroups(params: NetworkInfo["params"]): SettingGroup[] {
  const groupedModules = GROUPS.flatMap(({ modules }) => modules);
  const otherModules = Object.keys(params).filter(module => !groupedModules.includes(module));
  const groups = [...GROUPS, { title: "Other", modules: otherModules }];

  return groups
    .map(({ title, modules }) => ({ title, settings: modules.flatMap(module => toModuleSettings(module, params)) }))
    .filter(({ settings }) => settings.length > 0);
}

function toModuleSettings(module: string, params: Record<string, unknown>): NetworkSetting[] {
  const moduleParams = params[module];
  if (!isRecord(moduleParams)) return [];

  const values = new Map(flatten(module, moduleParams));
  const describedFields = Object.keys(DESCRIPTIONS).filter(field => field.startsWith(`${module}.`));
  const otherFields = [...values.keys()].filter(field => !describedFields.includes(field));

  return [...describedFields, ...otherFields].flatMap(field => toSetting(field, values.get(field)) ?? []);
}

function flatten(path: string, value: object): Array<[field: string, value: unknown]> {
  return Object.entries(value).flatMap(([key, nested]): Array<[string, unknown]> => {
    const field = `${path}.${key}`;
    return isRecord(nested) && !isCoin(nested) ? flatten(field, nested) : [[field, nested]];
  });
}

function toSetting(field: string, value: unknown): NetworkSetting | undefined {
  const { label, format, whenLeftOut } = DESCRIPTIONS[field] ?? { label: toLabel(field) };
  const isLeftOut = value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);

  if (isLeftOut) return whenLeftOut === undefined ? undefined : { label, field, value: [whenLeftOut] };
  return { label, field, value: toValueParts(value, format) };
}

function toValueParts(value: unknown, format: ValueFormat | undefined): SummaryPart[] {
  if (isCoin(value)) return [{ kind: "coins", coins: [value] }];
  if (Array.isArray(value)) return value.every(isCoin) ? [{ kind: "coins", coins: value }] : value.flatMap(item => toValueParts(item, format));
  if (typeof value === "boolean") return [value ? "Yes" : "No"];
  if (typeof value === "string" || typeof value === "number") return [format ? formatAs(format, String(value)) : describeText(String(value))];

  return [JSON.stringify(value)];
}

function formatAs(format: ValueFormat, value: string): SummaryPart {
  switch (format) {
    case "basisPoints":
      return formatRate(Number(value) / 10_000);
    case "percent":
      return formatRate(Number(value) / 100);
    case "bytes":
      return formatBytes(Number(value));
    case "optionalLimit":
      return value === "-1" ? "No limit" : describeText(value);
    case "token":
      return tokenLabel(value);
  }
}

/** Tells what a value is by its form, which the chain keeps to: `600s` is a time and 18 decimals are a share. */
function describeText(value: string): SummaryPart {
  if (/^\d+$/.test(value)) return Number(value).toLocaleString("en-US");
  if (/^\d+\.\d{18}$/.test(value)) return formatRate(Number(value));
  if (/^\d+(\.\d+)?s$/.test(value)) return describeSeconds(Number(value.slice(0, -1)));
  if (/^akash1[a-z\d]+$/.test(value)) return { kind: "account", address: value };

  return value.startsWith("/") ? messageTypeLabel(value) : value;
}

function formatRate(share: number) {
  return `${(share * 100).toLocaleString("en-US", { maximumFractionDigits: 4 })}%`;
}

/** In the largest unit that fits without a rest, as the settings are round numbers. */
function describeSeconds(seconds: number) {
  const { unit, seconds: size } = DURATION_UNITS.find(({ seconds: size }) => seconds >= size && seconds % size === 0) ?? { unit: "second", seconds: 1 };
  const count = seconds / size;

  return `${count.toLocaleString("en-US")} ${unit}${count === 1 ? "" : "s"}`;
}

function toLabel(field: string) {
  const words = field.split(".").slice(1).join(" ").replaceAll("_", " ");

  return words.charAt(0).toUpperCase() + words.slice(1);
}
