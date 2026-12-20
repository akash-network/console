import { describe, expect, it } from "vitest";

import type { ChainProposal } from "@src/gov/gov-proposal-query";
import type { StoredProposal } from "@src/gov/proposal-fill";
import { proposalFill } from "@src/gov/proposal-fill";

const DEPOSIT_END = new Date("2026-11-15T10:00:00Z");
const VOTING_START = new Date("2026-11-02T08:30:00Z");
const VOTING_END = new Date("2026-11-09T08:30:00Z");
const TALLY = { yes: "900", abstain: "50", no: "40", noWithVeto: "10" };

describe("proposalFill", () => {
  it("fills every missing time and the final tally of an ended proposal", () => {
    const fill = proposalFill(stored({ status: "passed" }), chain({ finalTally: TALLY }));

    expect(fill).toEqual({
      depositEndTime: DEPOSIT_END,
      votingStartTime: VOTING_START,
      votingEndTime: VOTING_END,
      finalTallyYes: "900",
      finalTallyAbstain: "50",
      finalTallyNo: "40",
      finalTallyNoWithVeto: "10"
    });
  });

  it("returns null once the stored proposal agrees with the chain", () => {
    const fill = proposalFill(
      stored({
        status: "rejected",
        depositEndTime: new Date(DEPOSIT_END),
        votingStartTime: new Date(VOTING_START),
        votingEndTime: new Date(VOTING_END),
        finalTallyYes: "900",
        finalTallyAbstain: "50",
        finalTallyNo: "40",
        finalTallyNoWithVeto: "10"
      }),
      chain({ finalTally: TALLY })
    );

    expect(fill).toBeNull();
  });

  it("corrects a voting end the chain moved, as it does when it converts a rejected expedited proposal", () => {
    const movedEnd = new Date("2026-11-16T08:30:00Z");

    const fill = proposalFill(
      stored({ status: "voting_period", depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END }),
      chain({ votingEndTime: movedEnd })
    );

    expect(fill).toEqual({ votingEndTime: movedEnd });
  });

  it("keeps a stored time the chain does not report", () => {
    const fill = proposalFill(stored({ status: "deposit_period", votingStartTime: VOTING_START }), chain({ votingStartTime: null, votingEndTime: null }));

    expect(fill).toEqual({ depositEndTime: DEPOSIT_END });
  });

  it("holds the tally back while the stored proposal is still in voting", () => {
    const fill = proposalFill(
      stored({ status: "voting_period", depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END }),
      chain({ finalTally: TALLY })
    );

    expect(fill).toBeNull();
  });

  it.each([
    ["yes", { finalTallyYes: "1" }],
    ["abstain", { finalTallyAbstain: "1" }],
    ["no", { finalTallyNo: "1" }],
    ["no with veto", { finalTallyNoWithVeto: "1" }]
  ])("rewrites the tally when its %s count differs from the chain's", (_count, difference) => {
    const fill = proposalFill(
      stored({
        status: "failed",
        depositEndTime: DEPOSIT_END,
        votingStartTime: VOTING_START,
        votingEndTime: VOTING_END,
        finalTallyYes: "900",
        finalTallyAbstain: "50",
        finalTallyNo: "40",
        finalTallyNoWithVeto: "10",
        ...difference
      }),
      chain({ finalTally: TALLY })
    );

    expect(fill).toEqual({ finalTallyYes: "900", finalTallyAbstain: "50", finalTallyNo: "40", finalTallyNoWithVeto: "10" });
  });

  function stored(input: Partial<StoredProposal> & Pick<StoredProposal, "status">): StoredProposal {
    return {
      id: 7,
      depositEndTime: null,
      votingStartTime: null,
      votingEndTime: null,
      finalTallyYes: null,
      finalTallyAbstain: null,
      finalTallyNo: null,
      finalTallyNoWithVeto: null,
      ...input
    };
  }

  function chain(input: Partial<ChainProposal>): ChainProposal {
    return { id: 7, depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END, finalTally: null, ...input };
  }
});
