import { EXCHANGE } from "./accounts";

import type { NetworkInfo } from "@/services/explorer-api/explorer-api.service";

const NETWORK_INFO: NetworkInfo = {
  height: 30_074_277,
  time: "2026-12-22T18:16:23.000Z",
  supply: [
    { denom: "uact", amount: "289334625196" },
    { denom: "uakt", amount: "300000000000000" }
  ],
  bondDenom: "uakt",
  bonded: "75000000000000",
  notBonded: "20000000000000",
  bondedRatio: "0.250000000000000000",
  inflation: "0.040000000000000000",
  annualProvisions: "12000000000000.000000000000000000",
  communityPool: [{ denom: "uakt", amount: "5200000000000.500000000000000000" }],
  params: {
    staking: { bond_denom: "uakt", unbonding_time: "1814400s", max_validators: 100, min_commission_rate: "0.050000000000000000" },
    gov: { min_deposit: [{ denom: "uakt", amount: "1000000000" }], voting_period: "604800s", burn_vote_veto: true },
    consensus: { block: { max_gas: "-1", max_bytes: "22020096" } },
    oracle: { sources: [EXCHANGE], next_setting: "600s" }
  },
  software: { chainId: "akashnet-2", akash: "2.4.1", cosmosSdk: "0.53.9-akash.0", cometBft: "0.38.26" }
};

export const NETWORK_RESPONSES = { "/explorer/v1/network-info": { data: NETWORK_INFO } };
