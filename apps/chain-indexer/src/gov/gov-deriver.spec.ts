import { describe, expect, it } from "vitest";

import { collectGovAddresses, deriveGovChanges } from "@src/gov/gov-deriver";
import type { DecodedBlock, DecodedEvent } from "@src/pipeline/decoded-block";

const MSG_SUBMIT_PROPOSAL = "/cosmos.gov.v1.MsgSubmitProposal";
const MSG_SUBMIT_PROPOSAL_V1BETA1 = "/cosmos.gov.v1beta1.MsgSubmitProposal";
const MSG_VOTE = "/cosmos.gov.v1.MsgVote";
const MSG_VOTE_WEIGHTED = "/cosmos.gov.v1.MsgVoteWeighted";
const MSG_DEPOSIT = "/cosmos.gov.v1.MsgDeposit";
const MSG_EXEC = "/cosmos.authz.v1beta1.MsgExec";
const SUBMIT_TIME = new Date("2026-08-13T00:00:00Z");

describe("deriveGovChanges", () => {
  it("derives a v1 proposal with the id from its submit_proposal event, plus the initial deposit", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_SUBMIT_PROPOSAL,
            body: {
              proposer: "akash1prop",
              title: "Upgrade",
              summary: "Do it",
              metadata: "meta",
              messages: [{ typeUrl: "/x", value: "AA==" }],
              initialDeposit: [{ denom: "uakt", amount: "1000" }]
            }
          }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "7" }, 0)]
      })
    );

    expect(changes.proposals).toEqual([
      {
        id: 7,
        proposerAddress: "akash1prop",
        title: "Upgrade",
        summary: "Do it",
        messages: [{ typeUrl: "/x", value: "AA==" }],
        metadata: "meta",
        submitTime: SUBMIT_TIME,
        submitHeight: 100,
        initialDeposit: [{ denom: "uakt", amount: "1000" }]
      }
    ]);
    expect(changes.deposits).toEqual([{ proposalId: 7, depositorAddress: "akash1prop", amount: [{ denom: "uakt", amount: "1000" }], height: 100 }]);
  });

  it("keeps a v1beta1 proposal's legacy content under messages and leaves title/summary null", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_SUBMIT_PROPOSAL_V1BETA1,
            body: { proposer: "akash1prop", content: { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: "BB==" }, initialDeposit: [] }
          }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "8" }, 0)]
      })
    );

    expect(changes.proposals[0]).toMatchObject({ id: 8, title: null, summary: null, messages: { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: "BB==" } });
    expect(changes.deposits).toEqual([]);
  });

  it("assigns distinct ids when one early-mainnet tx submits two proposals without msg_index", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_SUBMIT_PROPOSAL_V1BETA1,
            body: { proposer: "akash1a", content: { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: "AA==" }, initialDeposit: [] },
            index: 0
          },
          {
            typeUrl: MSG_SUBMIT_PROPOSAL_V1BETA1,
            body: { proposer: "akash1b", content: { typeUrl: "/cosmos.gov.v1beta1.TextProposal", value: "BB==" }, initialDeposit: [] },
            index: 1
          }
        ],
        txEvents: [
          event("submit_proposal", { proposal_id: "4" }),
          event("submit_proposal", { proposal_type: "Text", voting_period_start: "4" }),
          event("submit_proposal", { proposal_id: "5" }),
          event("submit_proposal", { proposal_type: "Text", voting_period_start: "5" })
        ]
      })
    );

    expect(changes.proposals.map(proposal => proposal.id)).toEqual([4, 5]);
  });

  it("takes the proposal id from a pair of unindexed submit_proposal events the way early mainnet emits them", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_SUBMIT_PROPOSAL_V1BETA1,
            body: {
              proposer: "akash1prop",
              content: { typeUrl: "/cosmos.params.v1beta1.ParameterChangeProposal", value: "AA==" },
              initialDeposit: [{ denom: "uakt", amount: "1000000000" }]
            }
          }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "4" }), event("submit_proposal", { proposal_type: "ParameterChange", voting_period_start: "4" })]
      })
    );

    expect(changes.proposals[0]).toMatchObject({ id: 4, proposerAddress: "akash1prop" });
    expect(changes.deposits).toEqual([{ proposalId: 4, depositorAddress: "akash1prop", amount: [{ denom: "uakt", amount: "1000000000" }], height: 100 }]);
    expect(changes.statusUpdates).toEqual([{ proposalId: 4, status: "voting_period", onlyFromDepositPeriod: true }]);
    expect(changes.votingStarts).toEqual([{ proposalId: 4, votingStartTime: SUBMIT_TIME }]);
  });

  it("stamps the voting start with the block time when a v1 submit meets the min deposit", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "Upgrade", initialDeposit: [{ denom: "uakt", amount: "1000" }] } }],
        txEvents: [event("submit_proposal", { proposal_id: "7", proposal_messages: ",/x" }, 0), event("submit_proposal", { voting_period_start: "7" }, 0)]
      })
    );

    expect(changes.votingStarts).toEqual([{ proposalId: 7, votingStartTime: SUBMIT_TIME }]);
    expect(changes.statusUpdates).toEqual([{ proposalId: 7, status: "voting_period", onlyFromDepositPeriod: true }]);
  });

  it("leaves voting unstarted for a submit below the min deposit", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "Upgrade" } }],
        txEvents: [event("submit_proposal", { proposal_id: "7" }, 0)]
      })
    );

    expect(changes.votingStarts).toEqual([]);
    expect(changes.statusUpdates).toEqual([]);
  });

  it("starts voting when a deposit brings the proposal to its min deposit", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1dep", amount: [{ denom: "uakt", amount: "500" }] } }],
        txEvents: [event("proposal_deposit", { amount: "500uakt", proposal_id: "7" }, 0), event("proposal_deposit", { voting_period_start: "7" }, 0)]
      })
    );

    expect(changes.votingStarts).toEqual([{ proposalId: 7, votingStartTime: SUBMIT_TIME }]);
    expect(changes.statusUpdates).toEqual([{ proposalId: 7, status: "voting_period", onlyFromDepositPeriod: true }]);
  });

  it("starts voting from the event when the deposit is wrapped in an authz exec", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_EXEC, body: { grantee: "akash1grantee", msgs: [] } }],
        txEvents: [event("proposal_deposit", { voting_period_start: "12" })]
      })
    );

    expect(changes.votingStarts).toEqual([{ proposalId: 12, votingStartTime: SUBMIT_TIME }]);
  });

  it("leaves voting unstarted for a deposit below the min deposit", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1dep", amount: [{ denom: "uakt", amount: "500" }] } }],
        txEvents: [event("proposal_deposit", { amount: "500uakt", proposal_id: "7" }, 0)]
      })
    );

    expect(changes.votingStarts).toEqual([]);
    expect(changes.statusUpdates).toEqual([]);
  });

  it("ignores a voting_period_start attribute on an event that is not a gov submit or deposit", () => {
    const changes = deriveGovChanges(block({ txEvents: [event("message", { voting_period_start: "7" })] }));

    expect(changes.votingStarts).toEqual([]);
  });

  it("ignores a voting_period_start that is not a proposal id", () => {
    const changes = deriveGovChanges(block({ txEvents: [event("proposal_deposit", { voting_period_start: "seven" })] }));

    expect(changes.votingStarts).toEqual([]);
  });

  it("skips the voting start of a failed transaction", () => {
    const changes = deriveGovChanges(block({ code: 5, txEvents: [event("proposal_deposit", { voting_period_start: "7" })] }));

    expect(changes.votingStarts).toEqual([]);
    expect(changes.statusUpdates).toEqual([]);
  });

  it("records a stub proposal from the submit event when the decoded body is missing", () => {
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: null }],
        txEvents: [event("submit_proposal", { proposal_id: "42" }, 0)],
        signerAddresses: ["akash1prop"]
      })
    );

    expect(changes.proposals).toEqual([
      {
        id: 42,
        proposerAddress: "akash1prop",
        title: null,
        summary: null,
        messages: null,
        metadata: null,
        submitTime: SUBMIT_TIME,
        submitHeight: 100,
        initialDeposit: []
      }
    ]);
  });

  it("takes the initial deposit of a submit it cannot decode from its first deposit event, and later ones from their messages", () => {
    const { proposals, deposits } = deriveGovChanges(
      block({
        messages: [
          { typeUrl: MSG_SUBMIT_PROPOSAL, body: null },
          { typeUrl: MSG_DEPOSIT, body: { proposalId: "335", depositor: "akash1friend", amount: [{ denom: "uakt", amount: "5" }] } }
        ],
        txEvents: [
          event("proposal_deposit", { proposal_id: "7", depositor: "akash1other", amount: "9uakt" }, 0),
          event("submit_proposal", { proposal_id: "335" }, 0),
          event("proposal_deposit", { proposal_id: "335", depositor: "akash1prop", amount: "800000000uakt,3uact" }, 0),
          event("proposal_deposit", { proposal_id: "335", depositor: "akash1friend", amount: "5uakt" }, 1)
        ],
        signerAddresses: ["akash1hot"]
      })
    );

    const initialDeposit = [
      { denom: "uakt", amount: "800000000" },
      { denom: "uact", amount: "3" }
    ];
    expect(proposals).toEqual([expect.objectContaining({ id: 335, proposerAddress: "akash1prop", initialDeposit })]);
    expect(deposits.map(({ depositorAddress, amount }) => [depositorAddress, amount])).toEqual([
      ["akash1prop", [...initialDeposit].reverse()],
      ["akash1friend", [{ denom: "uakt", amount: "5" }]]
    ]);
  });

  it("credits the initial deposit to the signer on the chain versions whose event does not name the depositor", () => {
    const { proposals, deposits } = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: null }],
        txEvents: [event("submit_proposal", { proposal_id: "42" }, 0), event("proposal_deposit", { proposal_id: "42", amount: "6uakt" }, 0)],
        signerAddresses: ["akash1prop"]
      })
    );

    expect(proposals).toEqual([expect.objectContaining({ proposerAddress: "akash1prop" })]);
    expect(deposits).toEqual([expect.objectContaining({ depositorAddress: "akash1prop", amount: [{ denom: "uakt", amount: "6" }] })]);
  });

  it("takes the proposer and deposit of a submit hidden in nested execs from its events", () => {
    const { proposals, deposits } = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_EXEC, body: { msgs: [] } }],
        txEvents: [
          event("submit_proposal", { proposal_id: "10" }, 0),
          event("proposal_deposit", { proposal_id: "10", depositor: "akash1a", amount: "4uakt" }, 0)
        ],
        signerAddresses: ["akash1hot"]
      })
    );

    expect(proposals).toEqual([expect.objectContaining({ id: 10, proposerAddress: "akash1a", initialDeposit: [{ denom: "uakt", amount: "4" }] })]);
    expect(deposits).toEqual([expect.objectContaining({ proposalId: 10, depositorAddress: "akash1a" })]);
  });

  it("skips a submit proposal whose id cannot be resolved from an event", () => {
    const changes = deriveGovChanges(block({ messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "T" } }], txEvents: [] }));

    expect(changes.proposals).toEqual([]);
  });

  it("links each proposal to its own submit_proposal event by msg_index", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          { typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1a", title: "A" }, index: 0 },
          { typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1b", title: "B" }, index: 1 }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "20" }, 1), event("submit_proposal", { proposal_id: "10" }, 0)]
      })
    );

    expect(changes.proposals.map(proposal => [proposal.id, proposal.title])).toEqual([
      [10, "A"],
      [20, "B"]
    ]);
  });

  it("derives a plain vote as a single full-weight option and promotes the proposal into voting", () => {
    const changes = deriveGovChanges(block({ messages: [{ typeUrl: MSG_VOTE, body: { proposalId: "7", voter: "akash1voter", option: 1 } }] }));

    expect(changes.votes).toEqual([{ proposalId: 7, voterAddress: "akash1voter", options: [{ option: "yes", weight: "1.000000000000000000" }], height: 100 }]);
    expect(changes.statusUpdates).toEqual([{ proposalId: 7, status: "voting_period", onlyFromDepositPeriod: true }]);
  });

  it("credits votes and deposits sent through authz to the accounts that granted it, not to the signer", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_EXEC,
            body: {
              grantee: "akash1hot",
              msgs: [
                { typeUrl: MSG_VOTE, decoded: { proposalId: "7", voter: "akash1validator", option: 3 } },
                { typeUrl: MSG_DEPOSIT, decoded: { proposalId: "8", depositor: "akash1granter", amount: [{ denom: "uakt", amount: "500" }] } }
              ]
            }
          }
        ],
        signerAddresses: ["akash1hot"]
      })
    );

    expect(changes.votes).toEqual([
      { proposalId: 7, voterAddress: "akash1validator", options: [{ option: "no", weight: "1.000000000000000000" }], height: 100 }
    ]);
    expect(changes.deposits).toEqual([{ proposalId: 8, depositorAddress: "akash1granter", amount: [{ denom: "uakt", amount: "500" }], height: 100 }]);
  });

  it("pairs a proposal submitted through authz with the event at its own position, and keeps a stub for one it cannot read", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_EXEC,
            body: {
              msgs: [
                { typeUrl: MSG_SUBMIT_PROPOSAL },
                { typeUrl: MSG_SUBMIT_PROPOSAL, decoded: { proposer: "akash1b", title: "B" } },
                { typeUrl: MSG_SUBMIT_PROPOSAL, decoded: { proposer: "akash1c", title: "C" } }
              ]
            }
          }
        ],
        txEvents: [
          event("submit_proposal", { proposal_id: "10", authz_msg_index: "0" }, 0),
          event("submit_proposal", { proposal_id: "11", authz_msg_index: "1" }, 0),
          event("submit_proposal", { voting_period_start: "11", authz_msg_index: "1" }, 0),
          event("submit_proposal", { proposal_id: "12", authz_msg_index: "2" }, 0),
          event("submit_proposal", { proposal_id: "13", authz_msg_index: "1" }, 1)
        ],
        signerAddresses: ["akash1hot"]
      })
    );

    expect(changes.proposals.map(({ id, title, proposerAddress }) => [id, title, proposerAddress])).toEqual([
      [11, "B", "akash1b"],
      [12, "C", "akash1c"],
      [10, null, null],
      [13, null, null]
    ]);
  });

  it("adds no stub for a deposit to an earlier proposal, and one stub for a proposal named by two events", () => {
    const changes = deriveGovChanges(
      block({
        txEvents: [
          event("proposal_deposit", { proposal_id: "7" }, 0),
          event("submit_proposal", { proposal_id: "10" }, 0),
          event("submit_proposal", { proposal_id: "10", proposal_type: "Text" }, 0)
        ]
      })
    );

    expect(changes.proposals.map(({ id }) => id)).toEqual([10]);
  });

  it("passes over events that carry no id or belong to a deposit when it looks for the id of a submit", () => {
    const messages = [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "A" } }];
    const events = (msgIndex?: number) => [
      event("proposal_deposit", { proposal_id: "7" }, msgIndex),
      event("submit_proposal", { voting_period_start: "10" }, msgIndex),
      event("submit_proposal", { proposal_id: "10" }, msgIndex)
    ];

    for (const txEvents of [events(), events(0)]) {
      expect(deriveGovChanges(block({ messages, txEvents })).proposals.map(({ id, title }) => [id, title])).toEqual([[10, "A"]]);
    }
  });

  it("keeps a stub rather than guess the id of a proposal submitted through nested execs", () => {
    const submit = { typeUrl: MSG_SUBMIT_PROPOSAL, decoded: { proposer: "akash1a", title: "A" } };
    const changes = deriveGovChanges(
      block({
        messages: [{ typeUrl: MSG_EXEC, body: { msgs: [{ typeUrl: MSG_EXEC, decoded: { msgs: [submit] } }] } }],
        txEvents: [event("submit_proposal", { proposal_id: "10", authz_msg_index: "0" }, 0)]
      })
    );

    expect(changes.proposals).toEqual([
      {
        id: 10,
        proposerAddress: null,
        title: null,
        summary: null,
        messages: null,
        metadata: null,
        submitTime: SUBMIT_TIME,
        submitHeight: 100,
        initialDeposit: []
      }
    ]);
  });

  it("lists every address the changes refer to", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          { typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "A" } },
          { typeUrl: MSG_VOTE, body: { proposalId: "7", voter: "akash1voter", option: 1 } },
          { typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1dep", amount: [{ denom: "uakt", amount: "500" }] } }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "10" }, 0)]
      })
    );
    const withoutProposer = deriveGovChanges(
      block({ messages: [{ typeUrl: MSG_SUBMIT_PROPOSAL, body: null }], txEvents: [event("submit_proposal", { proposal_id: "11" }, 0)] })
    );

    expect([...collectGovAddresses([changes, withoutProposer])]).toEqual(["akash1prop", "akash1voter", "akash1dep"]);
  });

  it("maps a weighted vote's options", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          {
            typeUrl: MSG_VOTE_WEIGHTED,
            body: {
              proposalId: "7",
              voter: "akash1voter",
              options: [
                { option: 1, weight: "0.700000000000000000" },
                { option: 3, weight: "0.300000000000000000" }
              ]
            }
          }
        ]
      })
    );

    expect(changes.votes[0].options).toEqual([
      { option: "yes", weight: "0.700000000000000000" },
      { option: "no", weight: "0.300000000000000000" }
    ]);
  });

  it("drops a vote whose option is unspecified", () => {
    const changes = deriveGovChanges(block({ messages: [{ typeUrl: MSG_VOTE, body: { proposalId: "7", voter: "akash1voter", option: 0 } }] }));

    expect(changes.votes).toEqual([]);
    expect(changes.statusUpdates).toEqual([]);
  });

  it("derives a standalone deposit", () => {
    const changes = deriveGovChanges(
      block({ messages: [{ typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1dep", amount: [{ denom: "uakt", amount: "500" }] } }] })
    );

    expect(changes.deposits).toEqual([{ proposalId: 7, depositorAddress: "akash1dep", amount: [{ denom: "uakt", amount: "500" }], height: 100 }]);
  });

  it("sums a proposer's initial deposit and a same-block deposit into one row instead of dropping the second", () => {
    const changes = deriveGovChanges(
      block({
        messages: [
          { typeUrl: MSG_SUBMIT_PROPOSAL, body: { proposer: "akash1prop", title: "Upgrade", initialDeposit: [{ denom: "uakt", amount: "1000" }] }, index: 0 },
          { typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1prop", amount: [{ denom: "uakt", amount: "500" }] }, index: 1 }
        ],
        txEvents: [event("submit_proposal", { proposal_id: "7" }, 0)]
      })
    );

    expect(changes.deposits).toEqual([{ proposalId: 7, depositorAddress: "akash1prop", amount: [{ denom: "uakt", amount: "1500" }], height: 100 }]);
  });

  it("skips vote and deposit messages from a failed transaction", () => {
    const changes = deriveGovChanges(
      block({
        code: 5,
        messages: [
          { typeUrl: MSG_VOTE, body: { proposalId: "7", voter: "akash1voter", option: 1 } },
          { typeUrl: MSG_DEPOSIT, body: { proposalId: "7", depositor: "akash1dep", amount: [{ denom: "uakt", amount: "500" }] } }
        ]
      })
    );

    expect(changes.votes).toEqual([]);
    expect(changes.deposits).toEqual([]);
    expect(changes.statusUpdates).toEqual([]);
  });

  it("maps an active_proposal result to a terminal status", () => {
    const changes = deriveGovChanges(block({ blockEvents: [event("active_proposal", { proposal_id: "7", proposal_result: "proposal_passed" })] }));

    expect(changes.statusUpdates).toEqual([{ proposalId: 7, status: "passed" }]);
  });

  it("maps an unknown active_proposal result to failed", () => {
    const changes = deriveGovChanges(block({ blockEvents: [event("active_proposal", { proposal_id: "7", proposal_result: "proposal_unknown" })] }));

    expect(changes.statusUpdates).toEqual([{ proposalId: 7, status: "failed" }]);
  });

  it("keeps an expedited proposal the chain rejected in voting, since it continues as a regular proposal", () => {
    const changes = deriveGovChanges(block({ blockEvents: [event("active_proposal", { proposal_id: "7", proposal_result: "expedited_proposal_rejected" })] }));

    expect(changes.statusUpdates).toEqual([]);
  });

  it("maps an inactive_proposal to failed", () => {
    const changes = deriveGovChanges(block({ blockEvents: [event("inactive_proposal", { proposal_id: "9" })] }));

    expect(changes.statusUpdates).toEqual([{ proposalId: 9, status: "failed" }]);
  });
});

function block(input: {
  height?: number;
  code?: number;
  messages?: { typeUrl: string; body: unknown; index?: number }[];
  txEvents?: DecodedEvent[];
  blockEvents?: DecodedEvent[];
  signerAddresses?: string[];
}): DecodedBlock {
  const messages = input.messages ?? [];
  return {
    height: input.height ?? 100,
    datetime: SUBMIT_TIME,
    hash: Buffer.alloc(0),
    parentHash: null,
    proposerAddress: "P",
    transactions:
      messages.length > 0 || input.txEvents
        ? [
            {
              index: 0,
              hash: Buffer.alloc(0),
              code: input.code ?? 0,
              gasUsed: 0,
              gasWanted: 0,
              fee: [],
              messages: messages.map((message, index) => ({ index: message.index ?? index, typeUrl: message.typeUrl, body: message.body })),
              events: input.txEvents ?? [],
              signerAddresses: input.signerAddresses ?? [],
              feePayer: null,
              feeGranter: null,
              memo: null,
              timeoutHeight: null,
              signers: [],
              codespace: null,
              errorLog: null,
              explorerEvents: []
            }
          ]
        : [],
    blockEvents: input.blockEvents ?? [],
    explorerBlockEvents: [],
    validatorPowers: [],
    lastCommit: null
  };
}

function event(type: string, attributes: Record<string, string>, msgIndex?: number): DecodedEvent {
  return msgIndex === undefined ? { type, attributes } : { type, attributes, msgIndex };
}
