import { describe, expect, it } from "vitest";

import type { ChainProposal } from "@src/gov/gov-proposal-query";
import type { StoredProposal } from "@src/gov/proposal-fill";
import { genesisProposalRow, proposalFill } from "@src/gov/proposal-fill";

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

  it("fills whether the proposal is expedited and why it could not be executed", () => {
    const open = { status: "failed", depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END } as const;

    expect(proposalFill(stored({ ...open, expedited: null }), chain({}))).toEqual({ expedited: false });
    expect(proposalFill(stored({ ...open, expedited: true }), chain({}))).toEqual({ expedited: false });
    expect(proposalFill(stored(open), chain({ failedReason: "out of gas" }))).toEqual({ failedReason: "out of gas" });
    expect(proposalFill(stored({ ...open, failedReason: "out of gas" }), chain({ failedReason: "out of gas" }))).toBeNull();
    expect(proposalFill(stored({ ...open, failedReason: "out of gas" }), chain({}))).toBeNull();
  });

  it("holds the failure reason back while the stored proposal is still in voting", () => {
    const fill = proposalFill(
      stored({ status: "voting_period", depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END }),
      chain({ failedReason: "out of gas" })
    );

    expect(fill).toBeNull();
  });

  it("fills the content of a proposal stored without its messages", () => {
    const fill = proposalFill(
      stored({ status: "voting_period", depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END, hasMessages: false }),
      chain({ title: "Upload contract", summary: "Why", metadata: "ipfs://1", messages: [{ typeUrl: "/cosmwasm.wasm.v1.MsgStoreCode" }] })
    );

    expect(fill).toEqual({ title: "Upload contract", summary: "Why", metadata: "ipfs://1", messages: [{ typeUrl: "/cosmwasm.wasm.v1.MsgStoreCode" }] });
  });

  function stored(input: Partial<StoredProposal> & Pick<StoredProposal, "status">): StoredProposal {
    return {
      id: 7,
      hasMessages: true,
      expedited: false,
      failedReason: null,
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
});

describe("genesisProposalRow", () => {
  it("keeps everything the chain knows about the proposal and no submit height", () => {
    const submitTime = new Date("2020-11-19T00:24:56Z");
    const messages = { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: "AA==" };

    const row = genesisProposalRow(chain({ status: "passed", messages, submitTime, totalDeposit: [{ denom: "uakt", amount: "5" }], finalTally: TALLY }));

    expect(row).toEqual({
      id: 7,
      status: "passed",
      title: "Proposal 7",
      summary: null,
      metadata: null,
      expedited: false,
      failedReason: null,
      messages,
      submitTime,
      totalDeposit: [{ denom: "uakt", amount: "5" }],
      depositEndTime: DEPOSIT_END,
      votingStartTime: VOTING_START,
      votingEndTime: VOTING_END,
      finalTallyYes: "900",
      finalTallyAbstain: "50",
      finalTallyNo: "40",
      finalTallyNoWithVeto: "10"
    });
  });

  it("leaves the deposit and the tally out while there are none", () => {
    const row = genesisProposalRow(chain({ status: "voting_period", totalDeposit: [], finalTally: null }));

    expect(row).toMatchObject({ status: "voting_period", totalDeposit: null });
    expect(row).not.toHaveProperty("finalTallyYes");
  });

  it("returns null for a status the index does not know", () => {
    expect(genesisProposalRow(chain({ status: null }))).toBeNull();
  });
});

function chain(input: Partial<ChainProposal>): ChainProposal {
  return {
    id: 7,
    status: "passed",
    title: "Proposal 7",
    summary: null,
    metadata: null,
    expedited: false,
    failedReason: null,
    messages: [],
    totalDeposit: [],
    submitTime: null,
    depositEndTime: DEPOSIT_END,
    votingStartTime: VOTING_START,
    votingEndTime: VOTING_END,
    finalTally: null,
    ...input
  };
}
