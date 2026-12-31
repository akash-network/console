import { Sink_QueryParamsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { QueryParamsResponse as MarketParamsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { Staking_QueryParamsResponse } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { fromHex, toBase64, toUtf8 } from "@cosmjs/encoding";
import { QueryTotalSupplyRequest, QueryTotalSupplyResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { QueryCommunityPoolResponse, QueryParamsResponse as DistributionParamsResponse } from "cosmjs-types/cosmos/distribution/v1beta1/query";
import { QueryAnnualProvisionsResponse, QueryInflationResponse, QueryParamsResponse as MintParamsResponse } from "cosmjs-types/cosmos/mint/v1beta1/query";
import { QueryParamsResponse as SlashingParamsResponse } from "cosmjs-types/cosmos/slashing/v1beta1/query";
import { QueryParamsResponse as StakingParamsResponse, QueryPoolResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";
import { describe, expect, it } from "vitest";

import {
  ANNUAL_PROVISIONS_PATH,
  bondDenomOf,
  bondedRatioOf,
  COMMUNITY_POOL_PATH,
  decodeAnnualProvisions,
  decodeCommunityPool,
  decodeInflation,
  decodeStakingPool,
  decodeTotalSupply,
  encodeTotalSupplyRequest,
  INFLATION_PATH,
  PARAMS_QUERIES,
  STAKING_POOL_PATH,
  TOTAL_SUPPLY_PATH
} from "@src/network-info/network-info-query";

describe("network info queries", () => {
  it("asks the bank, staking, mint and distribution modules for the network-wide figures", () => {
    expect([TOTAL_SUPPLY_PATH, STAKING_POOL_PATH, INFLATION_PATH, ANNUAL_PROVISIONS_PATH, COMMUNITY_POOL_PATH]).toEqual([
      "/cosmos.bank.v1beta1.Query/TotalSupply",
      "/cosmos.staking.v1beta1.Query/Pool",
      "/cosmos.mint.v1beta1.Query/Inflation",
      "/cosmos.mint.v1beta1.Query/AnnualProvisions",
      "/cosmos.distribution.v1beta1.Query/CommunityPool"
    ]);
  });

  it("asks every module the chain serves params for at its registered query path", () => {
    expect(PARAMS_QUERIES.map(({ module, path }) => [module, path])).toEqual([
      ["staking", "/cosmos.staking.v1beta1.Query/Params"],
      ["slashing", "/cosmos.slashing.v1beta1.Query/Params"],
      ["distribution", "/cosmos.distribution.v1beta1.Query/Params"],
      ["mint", "/cosmos.mint.v1beta1.Query/Params"],
      ["gov", "/cosmos.gov.v1.Query/Params"],
      ["bank", "/cosmos.bank.v1beta1.Query/Params"],
      ["consensus", "/cosmos.consensus.v1.Query/Params"],
      ["deployment", "/akash.deployment.v1beta4.Query/Params"],
      ["market", "/akash.market.v1beta5.Query/Params"],
      ["bme", "/akash.bme.v1.Query/Params"],
      ["oracle", "/akash.oracle.v2.Query/Params"],
      ["hold", "/akash.hold.v1.Query/Params"],
      ["sink", "/akash.sink.v1.Query/Params"],
      ["wasm", "/akash.wasm.v1.Query/Params"]
    ]);
  });

  it("requests a page of the total supply from the given page key", () => {
    const request = QueryTotalSupplyRequest.decode(fromHex(encodeTotalSupplyRequest(new Uint8Array([7, 8]))));

    expect(request.pagination).toMatchObject({ key: new Uint8Array([7, 8]), offset: 0n, limit: 1000n, countTotal: false, reverse: false });
  });

  it("reads a page of the total supply with the key of the next page", () => {
    const value = toBase64(
      QueryTotalSupplyResponse.encode(
        QueryTotalSupplyResponse.fromPartial({
          supply: [
            { denom: "uakt", amount: "300" },
            { denom: "uact", amount: "20" }
          ],
          pagination: { nextKey: new Uint8Array([1]) }
        })
      ).finish()
    );

    expect(decodeTotalSupply(value)).toEqual({
      items: [
        { denom: "uakt", amount: "300" },
        { denom: "uact", amount: "20" }
      ],
      nextKey: new Uint8Array([1])
    });
  });

  it("ends the total supply at a page with an empty next key", () => {
    const value = toBase64(
      QueryTotalSupplyResponse.encode(
        QueryTotalSupplyResponse.fromPartial({ supply: [{ denom: "uakt", amount: "1" }], pagination: { nextKey: new Uint8Array() } })
      ).finish()
    );

    expect(decodeTotalSupply(value).nextKey).toBeNull();
  });

  it("ends the total supply at a page without pagination", () => {
    expect(decodeTotalSupply(null)).toEqual({ items: [], nextKey: null });
  });

  it("reads the staking pool's bonded and not bonded tokens", () => {
    const value = toBase64(QueryPoolResponse.encode(QueryPoolResponse.fromPartial({ pool: { bondedTokens: "75", notBondedTokens: "20" } })).finish());

    expect(decodeStakingPool(value)).toEqual({ bondedTokens: "75", notBondedTokens: "20" });
  });

  it("reads an empty staking pool as zero tokens", () => {
    expect(decodeStakingPool(null)).toEqual({ bondedTokens: "0", notBondedTokens: "0" });
  });

  it("reads the inflation from its scaled decimal bytes", () => {
    const value = toBase64(QueryInflationResponse.encode({ inflation: toUtf8("40000000000000000") }).finish());

    expect(decodeInflation(value)).toBe("0.040000000000000000");
  });

  it("reads the annual provisions from their scaled decimal bytes", () => {
    const value = toBase64(QueryAnnualProvisionsResponse.encode({ annualProvisions: toUtf8("12042243998161800000000000000000") }).finish());

    expect(decodeAnnualProvisions(value)).toBe("12042243998161.800000000000000000");
  });

  it("reads a missing inflation as zero", () => {
    expect(decodeInflation(null)).toBe("0.000000000000000000");
  });

  it("reads the community pool's scaled decimal amounts per denom", () => {
    const value = toBase64(
      QueryCommunityPoolResponse.encode(
        QueryCommunityPoolResponse.fromPartial({
          pool: [
            { denom: "uakt", amount: "5168241882626122593616132902563" },
            { denom: "uact", amount: "" }
          ]
        })
      ).finish()
    );

    expect(decodeCommunityPool(value)).toEqual([
      { denom: "uakt", amount: "5168241882626.122593616132902563" },
      { denom: "uact", amount: "0.000000000000000000" }
    ]);
  });

  it("renders a module's params in the chain's own JSON form", () => {
    const value = toBase64(
      Staking_QueryParamsResponse.encode(
        Staking_QueryParamsResponse.fromPartial({
          params: { unbondingTime: { seconds: 1_814_400n, nanos: 0 }, maxValidators: 100, bondDenom: "uakt", minCommissionRate: "0.05" }
        })
      ).finish()
    );

    expect(decodeParams("staking", value)).toEqual({
      unbonding_time: "1814400s",
      max_validators: 100,
      bond_denom: "uakt",
      min_commission_rate: "0.050000000000000000"
    });
  });

  it("renders the staking params' decimals with all 18 places, as the chain does", () => {
    const value = toBase64(StakingParamsResponse.encode(StakingParamsResponse.fromPartial({ params: { minCommissionRate: "50000000000000000" } })).finish());

    expect(decodeParams("staking", value)).toMatchObject({ min_commission_rate: "0.050000000000000000" });
  });

  it("renders the mint params' decimals with all 18 places, as the chain does", () => {
    const value = toBase64(
      MintParamsResponse.encode(
        MintParamsResponse.fromPartial({
          params: {
            inflationRateChange: "1000000000000000000",
            inflationMax: "40000000000000000",
            inflationMin: "30000000000000000",
            goalBonded: "670000000000000000"
          }
        })
      ).finish()
    );

    expect(decodeParams("mint", value)).toMatchObject({
      inflation_rate_change: "1.000000000000000000",
      inflation_max: "0.040000000000000000",
      inflation_min: "0.030000000000000000",
      goal_bonded: "0.670000000000000000"
    });
  });

  it("renders the distribution params' decimals with all 18 places, as the chain does", () => {
    const value = toBase64(
      DistributionParamsResponse.encode(
        DistributionParamsResponse.fromPartial({
          params: { communityTax: "700000000000000000", baseProposerReward: "0", bonusProposerReward: "10000000000000000", withdrawAddrEnabled: true }
        })
      ).finish()
    );

    expect(decodeParams("distribution", value)).toEqual({
      community_tax: "0.700000000000000000",
      base_proposer_reward: "0.000000000000000000",
      bonus_proposer_reward: "0.010000000000000000",
      withdraw_addr_enabled: true
    });
  });

  it("renders the sink reporters threshold with all 18 places, as the chain does", () => {
    const value = toBase64(Sink_QueryParamsResponse.encode(Sink_QueryParamsResponse.fromPartial({ params: { reportersThreshold: "0.667" } })).finish());

    expect(decodeParams("sink", value)).toMatchObject({ reporters_threshold: "0.667000000000000000" });
  });

  it("leaves out a decimal param the chain does not set", () => {
    const value = toBase64(Staking_QueryParamsResponse.encode(Staking_QueryParamsResponse.fromPartial({ params: { bondDenom: "uakt" } })).finish());

    expect(decodeParams("staking", value)).toEqual({ bond_denom: "uakt" });
  });

  it("renders an akash module's params in the chain's own JSON form", () => {
    const value = toBase64(
      MarketParamsResponse.encode(
        MarketParamsResponse.fromPartial({ params: { bidMinDeposit: { denom: "uakt", amount: "500000" }, orderMaxBids: 20 } })
      ).finish()
    );

    expect(decodeParams("market", value)).toMatchObject({ bid_min_deposit: { denom: "uakt", amount: "500000" }, order_max_bids: 20 });
  });

  it("renders a module that answers no params as an empty object", () => {
    expect(decodeParams("bank", null)).toEqual({});
  });

  it("renders slashing's decimal bytes as decimals instead of base64", () => {
    const value = toBase64(
      SlashingParamsResponse.encode(
        SlashingParamsResponse.fromPartial({
          params: {
            signedBlocksWindow: 10_000n,
            minSignedPerWindow: toUtf8("50000000000000000"),
            downtimeJailDuration: { seconds: 600n, nanos: 0 },
            slashFractionDoubleSign: toUtf8("50000000000000000"),
            slashFractionDowntime: toUtf8("100000000000000")
          }
        })
      ).finish()
    );

    expect(decodeParams("slashing", value)).toEqual({
      signed_blocks_window: "10000",
      min_signed_per_window: "0.050000000000000000",
      downtime_jail_duration: "600s",
      slash_fraction_double_sign: "0.050000000000000000",
      slash_fraction_downtime: "0.000100000000000000"
    });
  });

  it("takes the bond denom from the staking params", () => {
    expect(bondDenomOf({ staking: { bond_denom: "uakt" } })).toBe("uakt");
  });

  it.each([{ staking: {} }, { staking: { bond_denom: "" } }, {}])("rejects staking params without a bond denom", params => {
    expect(() => bondDenomOf(params)).toThrow("The staking params carry no bond_denom");
  });

  it("divides the bonded tokens by the bond denom's supply, truncating past 18 decimals", () => {
    const supply = [
      { denom: "uact", amount: "1" },
      { denom: "uakt", amount: "3" }
    ];

    expect(bondedRatioOf("1", supply, "uakt")).toBe("0.333333333333333333");
  });

  it("has no bonded ratio while the bond denom has no supply", () => {
    expect(bondedRatioOf("1", [{ denom: "uact", amount: "5" }], "uakt")).toBeNull();
    expect(bondedRatioOf("0", [{ denom: "uakt", amount: "0" }], "uakt")).toBeNull();
  });

  function decodeParams(module: string, value: string | null) {
    const query = PARAMS_QUERIES.find(candidate => candidate.module === module);
    return query!.decode(value);
  }
});
