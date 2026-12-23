import {
  Hold_QueryParamsResponse,
  QueryParamsResponse as BmeParamsResponse,
  Sink_QueryParamsResponse,
  Wasm_QueryParamsResponse
} from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { QueryParamsResponse as DeploymentParamsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { QueryParamsResponse as MarketParamsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { QueryParamsResponse as OracleParamsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v2";
import { Gov_QueryParamsResponse, QueryParamsResponse as ConsensusParamsResponse } from "@akashnetwork/chain-sdk/private-types/cosmos.v1";
import {
  Bank_QueryParamsResponse,
  Distribution_QueryParamsResponse,
  Mint_QueryParamsResponse,
  Slashing_QueryParamsResponse,
  Staking_QueryParamsResponse
} from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { fromBase64, fromUtf8, toHex } from "@cosmjs/encoding";
import { QueryTotalSupplyRequest, QueryTotalSupplyResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { GetNodeInfoResponse } from "cosmjs-types/cosmos/base/tendermint/v1beta1/query";
import { QueryCommunityPoolResponse } from "cosmjs-types/cosmos/distribution/v1beta1/query";
import { QueryAnnualProvisionsResponse, QueryInflationResponse } from "cosmjs-types/cosmos/mint/v1beta1/query";
import { QueryParamsResponse as SlashingRawParamsResponse } from "cosmjs-types/cosmos/slashing/v1beta1/query";
import { QueryPoolResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";

import { decFromString, decToFixedString } from "@src/akash/dec";
import type { ChainSoftware, FeeCoin, NetworkParams } from "@src/db/schema";
import type { Page } from "@src/staking/staking-query";
import { formatDec } from "@src/staking/staking-query";

export const TOTAL_SUPPLY_PATH = "/cosmos.bank.v1beta1.Query/TotalSupply";
export const STAKING_POOL_PATH = "/cosmos.staking.v1beta1.Query/Pool";
export const INFLATION_PATH = "/cosmos.mint.v1beta1.Query/Inflation";
export const ANNUAL_PROVISIONS_PATH = "/cosmos.mint.v1beta1.Query/AnnualProvisions";
export const COMMUNITY_POOL_PATH = "/cosmos.distribution.v1beta1.Query/CommunityPool";
export const NODE_INFO_PATH = "/cosmos.base.tendermint.v1beta1.Service/GetNodeInfo";

const PAGE_LIMIT = 1000n;

interface JsonMessage<T> {
  decode(input: Uint8Array): T;
  toJSON(message: T): unknown;
}

export interface ParamsQuery {
  module: string;
  path: string;
  decode: (value: string | null) => Record<string, unknown>;
}

export interface StakingPool {
  bondedTokens: string;
  notBondedTokens: string;
}

/** Every module whose params the chain serves on mainnet and sandbox; a path the chain does not register fails the whole run. */
export const PARAMS_QUERIES: readonly ParamsQuery[] = [
  paramsQuery("staking", "/cosmos.staking.v1beta1.Query/Params", Staking_QueryParamsResponse, ["min_commission_rate"]),
  { module: "slashing", path: "/cosmos.slashing.v1beta1.Query/Params", decode: decodeSlashingParams },
  paramsQuery("distribution", "/cosmos.distribution.v1beta1.Query/Params", Distribution_QueryParamsResponse, [
    "community_tax",
    "base_proposer_reward",
    "bonus_proposer_reward"
  ]),
  paramsQuery("mint", "/cosmos.mint.v1beta1.Query/Params", Mint_QueryParamsResponse, [
    "inflation_rate_change",
    "inflation_max",
    "inflation_min",
    "goal_bonded"
  ]),
  paramsQuery("gov", "/cosmos.gov.v1.Query/Params", Gov_QueryParamsResponse),
  paramsQuery("bank", "/cosmos.bank.v1beta1.Query/Params", Bank_QueryParamsResponse),
  paramsQuery("consensus", "/cosmos.consensus.v1.Query/Params", ConsensusParamsResponse),
  paramsQuery("deployment", "/akash.deployment.v1beta4.Query/Params", DeploymentParamsResponse),
  paramsQuery("market", "/akash.market.v1beta5.Query/Params", MarketParamsResponse),
  paramsQuery("bme", "/akash.bme.v1.Query/Params", BmeParamsResponse),
  paramsQuery("oracle", "/akash.oracle.v2.Query/Params", OracleParamsResponse),
  paramsQuery("hold", "/akash.hold.v1.Query/Params", Hold_QueryParamsResponse),
  paramsQuery("sink", "/akash.sink.v1.Query/Params", Sink_QueryParamsResponse, ["reporters_threshold"]),
  paramsQuery("wasm", "/akash.wasm.v1.Query/Params", Wasm_QueryParamsResponse)
];

export function encodeTotalSupplyRequest(pageKey: Uint8Array): string {
  return toHex(
    QueryTotalSupplyRequest.encode(
      QueryTotalSupplyRequest.fromPartial({ pagination: { key: pageKey, offset: 0n, limit: PAGE_LIMIT, countTotal: false, reverse: false } })
    ).finish()
  );
}

export function decodeTotalSupply(value: string | null): Page<FeeCoin> {
  const response = QueryTotalSupplyResponse.decode(bytesOf(value));
  const nextKey = response.pagination?.nextKey;
  return {
    items: response.supply.map(({ denom, amount }) => ({ denom, amount })),
    nextKey: nextKey && nextKey.length > 0 ? nextKey : null
  };
}

export function decodeStakingPool(value: string | null): StakingPool {
  const { pool } = QueryPoolResponse.decode(bytesOf(value));
  return { bondedTokens: pool.bondedTokens || "0", notBondedTokens: pool.notBondedTokens || "0" };
}

export function decodeInflation(value: string | null): string {
  return legacyDecFromBytes(QueryInflationResponse.decode(bytesOf(value)).inflation);
}

export function decodeAnnualProvisions(value: string | null): string {
  return legacyDecFromBytes(QueryAnnualProvisionsResponse.decode(bytesOf(value)).annualProvisions);
}

export function decodeCommunityPool(value: string | null): FeeCoin[] {
  return QueryCommunityPoolResponse.decode(bytesOf(value)).pool.map(({ denom, amount }) => ({ denom, amount: formatDec(amount || "0") }));
}

export function decodeSoftware(value: string | null): ChainSoftware {
  const { defaultNodeInfo: node, applicationVersion: application } = GetNodeInfoResponse.decode(bytesOf(value));
  if (!node || !application) {
    throw new Error("The node does not say what it runs");
  }

  return {
    chainId: node.network,
    akash: withoutLeadingV(application.version),
    cosmosSdk: withoutLeadingV(application.cosmosSdkVersion),
    cometBft: withoutLeadingV(node.version)
  };
}

function withoutLeadingV(version: string) {
  return version.replace(/^v/, "");
}

/** The chain's bond denom, which the bonded ratio divides by the supply of. */
export function bondDenomOf(params: NetworkParams): string {
  const bondDenom = params.staking?.bond_denom;
  if (typeof bondDenom !== "string" || bondDenom.length === 0) {
    throw new Error("The staking params carry no bond_denom");
  }
  return bondDenom;
}

/** Bonded tokens over the bond denom's total supply, truncated like the chain's own `LegacyDec.QuoInt`; null while that supply is zero. */
export function bondedRatioOf(bondedTokens: string, supply: FeeCoin[], bondDenom: string): string | null {
  const bondDenomSupply = BigInt(supply.find(coin => coin.denom === bondDenom)?.amount ?? "0");
  if (bondDenomSupply === 0n) {
    return null;
  }
  return formatDec(((BigInt(bondedTokens) * 10n ** 18n) / bondDenomSupply).toString());
}

/** `legacyDecFields` are the params chain-sdk patches as `LegacyDec`, which it renders in their shortest form. */
function paramsQuery<T>(module: string, path: string, type: JsonMessage<T>, legacyDecFields: readonly string[] = []): ParamsQuery {
  return { module, path, decode: value => withFixedDecimals(paramsJsonOf(type, value), legacyDecFields) };
}

/** The chain's own JSON renders every `LegacyDec` with all 18 decimals, as the slashing params and the top-level figures are. */
function withFixedDecimals(params: Record<string, unknown>, legacyDecFields: readonly string[]): Record<string, unknown> {
  const rendered = { ...params };
  for (const field of legacyDecFields) {
    const value = params[field];
    if (typeof value === "string") {
      rendered[field] = decToFixedString(decFromString(value));
    }
  }
  return rendered;
}

function paramsJsonOf<T>(type: JsonMessage<T>, value: string | null): Record<string, unknown> {
  const json = type.toJSON(type.decode(bytesOf(value))) as { params?: Record<string, unknown> };
  return json.params ?? {};
}

/** chain-sdk renders slashing's `bytes` decimals as base64, so those three are read raw and written as decimals the way the chain's own JSON does. */
function decodeSlashingParams(value: string | null): Record<string, unknown> {
  const { params } = SlashingRawParamsResponse.decode(bytesOf(value));
  return {
    ...paramsJsonOf(Slashing_QueryParamsResponse, value),
    min_signed_per_window: legacyDecFromBytes(params.minSignedPerWindow),
    slash_fraction_double_sign: legacyDecFromBytes(params.slashFractionDoubleSign),
    slash_fraction_downtime: legacyDecFromBytes(params.slashFractionDowntime)
  };
}

/** A `LegacyDec` in a `bytes` field travels as the text of its 10^18-scaled integer. */
function legacyDecFromBytes(bytes: Uint8Array): string {
  return formatDec(fromUtf8(bytes) || "0");
}

function bytesOf(value: string | null): Uint8Array {
  return value ? fromBase64(value) : new Uint8Array();
}
