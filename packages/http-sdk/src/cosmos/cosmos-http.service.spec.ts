import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import type { HttpClient } from "../utils/httpClient";
import { CosmosHttpService } from "./cosmos-http.service";
import type { CosmosGovProposal, CosmosGovTallyResult } from "./types";

describe(CosmosHttpService.name, () => {
  describe("getProposals", () => {
    it("requests gov v1 proposals and returns them", async () => {
      const { service, httpClient, proposal } = setup();
      httpClient.get.mockResolvedValue({
        data: { proposals: [proposal], pagination: { next_key: null, total: "1" } }
      });

      const result = await service.getProposals();

      expect(httpClient.get).toHaveBeenCalledWith("/cosmos/gov/v1/proposals?pagination.limit=1000");
      expect(result).toEqual([proposal]);
    });
  });

  describe("getProposal", () => {
    it("requests a gov v1 proposal by id and returns it", async () => {
      const { service, httpClient, proposal } = setup();
      httpClient.get.mockResolvedValue({ data: { proposal } });

      const result = await service.getProposal(42);

      expect(httpClient.get).toHaveBeenCalledWith("/cosmos/gov/v1/proposals/42");
      expect(result).toEqual(proposal);
    });
  });

  describe("getProposalTally", () => {
    it("requests a gov v1 proposal tally by id and returns it", async () => {
      const { service, httpClient, tally } = setup();
      httpClient.get.mockResolvedValue({ data: { tally } });

      const result = await service.getProposalTally(42);

      expect(httpClient.get).toHaveBeenCalledWith("/cosmos/gov/v1/proposals/42/tally");
      expect(result).toEqual(tally);
    });
  });

  describe("getStakingUnbondingDelegationsByAddress", () => {
    it("requests the unbonding delegations of a delegator and returns them", async () => {
      const { service, httpClient } = setup();
      const response = {
        unbonding_responses: [
          {
            delegator_address: "akash1delegator",
            validator_address: "akashvaloper1validator",
            entries: [{ creation_height: "29807586", completion_time: "2026-12-25T16:02:14Z", initial_balance: "175052769", balance: "175052769" }]
          }
        ],
        pagination: { next_key: null, total: "1" }
      };
      httpClient.get.mockResolvedValue({ data: response });

      const result = await service.getStakingUnbondingDelegationsByAddress("akash1delegator");

      expect(httpClient.get).toHaveBeenCalledWith("/cosmos/staking/v1beta1/delegators/akash1delegator/unbonding_delegations?pagination.limit=1000");
      expect(result).toEqual(response);
    });
  });

  describe("lookups of a wallet at a past height", () => {
    it.each([
      { method: "getBankBalancesByAddress", url: "/cosmos/bank/v1beta1/balances/akash1wallet?pagination.limit=1000" },
      { method: "getStakingDelegationsByAddress", url: "/cosmos/staking/v1beta1/delegations/akash1wallet?pagination.limit=1000" },
      { method: "getStakingUnbondingDelegationsByAddress", url: "/cosmos/staking/v1beta1/delegators/akash1wallet/unbonding_delegations?pagination.limit=1000" }
    ] as const)("$method pins its query to the given height", async ({ method, url }) => {
      const { service, httpClient } = setup();
      const response = { pagination: { next_key: null, total: "0" } };
      httpClient.get.mockResolvedValue({ data: response });

      const result = await service[method]("akash1wallet", { height: 29767417 });

      expect(httpClient.get).toHaveBeenCalledExactlyOnceWith(url, { headers: { "x-cosmos-block-height": "29767417" } });
      expect(result).toEqual(response);
    });

    it.each([
      { method: "getBankBalancesByAddress", url: "/cosmos/bank/v1beta1/balances/akash1wallet?pagination.limit=1000" },
      { method: "getStakingDelegationsByAddress", url: "/cosmos/staking/v1beta1/delegations/akash1wallet?pagination.limit=1000" }
    ] as const)("$method asks for the latest state when no height is given", async ({ method, url }) => {
      const { service, httpClient } = setup();
      httpClient.get.mockResolvedValue({ data: {} });

      await service[method]("akash1wallet");

      expect(httpClient.get).toHaveBeenCalledExactlyOnceWith(url);
    });
  });

  function setup() {
    const tally: CosmosGovTallyResult = {
      yes_count: "100",
      abstain_count: "1",
      no_count: "2",
      no_with_veto_count: "0"
    };
    const proposal: CosmosGovProposal = {
      id: "42",
      messages: [],
      status: "PROPOSAL_STATUS_PASSED",
      final_tally_result: tally,
      submit_time: "2026-05-01T00:00:00Z",
      deposit_end_time: "2026-05-15T00:00:00Z",
      total_deposit: [{ denom: "uakt", amount: "1000000000" }],
      voting_start_time: "2026-05-01T00:00:00Z",
      voting_end_time: "2026-05-08T00:00:00Z",
      metadata: "",
      title: "Test proposal",
      summary: "Test proposal summary",
      proposer: "akash1proposer"
    };
    const httpClient = mock<HttpClient>();
    const service = new CosmosHttpService(httpClient);
    return { service, httpClient, proposal, tally };
  }
});
