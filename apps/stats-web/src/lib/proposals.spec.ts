import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { isOpenProposal, isResultPending, parseProposalFilters, parseProposalId, proposalEndTime, proposalTitle } from "./proposals";

import type { Proposal } from "@/services/explorer-api/explorer-api.service";

const DEPOSIT_END = "2026-12-10T00:00:00.000Z";
const VOTING_END = "2026-12-17T00:00:00.000Z";
const SUBMITTED = "2026-12-01T00:00:00.000Z";

describe(isOpenProposal.name, () => {
  it.each([
    ["voting_period", true],
    ["deposit_period", true],
    ["passed", false],
    ["rejected", false],
    ["failed", false],
    ["deposit_not_met", false]
  ] as const)("tells whether %s can still be decided", (status, isOpen) => {
    expect(isOpenProposal({ status })).toBe(isOpen);
  });
});

describe(isResultPending.name, () => {
  const FINAL_TALLY = { yes: "1", no: "0", noWithVeto: "0", abstain: "0" };

  it.each([
    ["deposit_period", null, true],
    ["voting_period", null, true],
    ["passed", null, true],
    ["passed", FINAL_TALLY, false],
    ["deposit_not_met", null, false]
  ] as const)("tells whether the result of a proposal in %s with the tally %j can still change", (status, finalTally, isPending) => {
    expect(isResultPending({ status, finalTally })).toBe(isPending);
  });
});

describe(parseProposalId.name, () => {
  it("reads only the number of a proposal", () => {
    expect(parseProposalId("354")).toBe(354);
    expect(["0", "", "12a", "-1", "1.5", "1234567890"].map(parseProposalId)).toEqual(Array(6).fill(undefined));
  });
});

describe(proposalTitle.name, () => {
  it("falls back to the number of a proposal without a title", () => {
    expect(proposalTitle({ id: 336, title: null })).toBe("Proposal #336");
    expect(proposalTitle({ id: 354, title: "Upgrade" })).toBe("Upgrade");
  });
});

describe(proposalEndTime.name, () => {
  it.each([
    ["the end of the deposit period while deposits are open", { status: "deposit_period", votingEndTime: VOTING_END }, DEPOSIT_END],
    ["the end of voting once voting started", { status: "voting_period", votingEndTime: VOTING_END }, VOTING_END],
    ["the end of the deposit period when voting never started", { status: "deposit_not_met", votingEndTime: null }, DEPOSIT_END],
    ["the submission when nothing else is known", { status: "deposit_not_met", votingEndTime: null, depositEndTime: null }, SUBMITTED]
  ] as const)("gives %s", (_, proposal, expected) => {
    expect(setup(proposal)).toBe(Date.parse(expected));
  });

  it("gives nothing when no time is known", () => {
    expect(setup({ status: "passed", votingEndTime: null, depositEndTime: null, submitTime: null })).toBeUndefined();
  });

  function setup(input: Partial<Proposal>) {
    return proposalEndTime(mock<Proposal>({ submitTime: SUBMITTED, depositEndTime: DEPOSIT_END, ...input }));
  }
});

describe(parseProposalFilters.name, () => {
  it("reads the filters and the page from the address", () => {
    expect(parseProposalFilters(new URLSearchParams("status=passed&kind=community_spend&before=120"))).toEqual({
      status: "passed",
      kind: "community_spend",
      before: 120
    });
  });

  it.each(["", "status=open&kind=poetry&before=abc", "status=toString&kind=constructor&before=0", "before=-1", "before=1e5", "before=12345678901"])(
    "ignores what it does not know in %j",
    query => {
      expect(parseProposalFilters(new URLSearchParams(query))).toEqual({ status: undefined, kind: undefined, before: undefined });
    }
  );
});
