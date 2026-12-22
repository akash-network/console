import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { isOpenProposal, proposalStatusLabel, selectOpenThenLatestProposals } from "./proposals";

import type { ProposalSummary } from "@/types";

describe(proposalStatusLabel.name, () => {
  it.each([
    ["PROPOSAL_STATUS_DEPOSIT_PERIOD", "Deposit"],
    ["PROPOSAL_STATUS_VOTING_PERIOD", "Voting"],
    ["PROPOSAL_STATUS_PASSED", "Passed"],
    ["PROPOSAL_STATUS_REJECTED", "Rejected"],
    ["PROPOSAL_STATUS_FAILED", "Failed"],
    ["PROPOSAL_STATUS_UNSPECIFIED", "Unknown"]
  ])("names %s %s", (status, label) => {
    expect(proposalStatusLabel(status)).toBe(label);
  });
});

describe(isOpenProposal.name, () => {
  it.each([
    ["PROPOSAL_STATUS_VOTING_PERIOD", true],
    ["PROPOSAL_STATUS_DEPOSIT_PERIOD", true],
    ["PROPOSAL_STATUS_PASSED", false],
    ["PROPOSAL_STATUS_REJECTED", false]
  ])("tells whether %s can still be decided", (status, isOpen) => {
    expect(isOpenProposal({ status })).toBe(isOpen);
  });
});

describe(selectOpenThenLatestProposals.name, () => {
  it("puts open proposals first and fills up with the newest decided ones", () => {
    const proposals = [
      proposalOf(1, "PROPOSAL_STATUS_VOTING_PERIOD"),
      proposalOf(2, "PROPOSAL_STATUS_PASSED"),
      proposalOf(5, "PROPOSAL_STATUS_REJECTED"),
      proposalOf(3, "PROPOSAL_STATUS_DEPOSIT_PERIOD"),
      proposalOf(4, "PROPOSAL_STATUS_PASSED")
    ];

    expect(selectOpenThenLatestProposals(proposals, 4).map(({ id }) => id)).toEqual([3, 1, 5, 4]);
  });

  it("lists every proposal once when they all fit", () => {
    const proposals = [proposalOf(1, "PROPOSAL_STATUS_VOTING_PERIOD"), proposalOf(2, "PROPOSAL_STATUS_PASSED")];

    expect(selectOpenThenLatestProposals(proposals, 5).map(({ id }) => id)).toEqual([1, 2]);
  });

  it("leaves the given list in its order", () => {
    const proposals = [proposalOf(1, "PROPOSAL_STATUS_PASSED"), proposalOf(2, "PROPOSAL_STATUS_PASSED")];

    selectOpenThenLatestProposals(proposals, 2);

    expect(proposals.map(({ id }) => id)).toEqual([1, 2]);
  });

  function proposalOf(id: number, status: string) {
    return mock<ProposalSummary>({ id, status });
  }
});
