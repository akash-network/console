import { listVotes, VALIDATOR_VOTES } from "./votes";

import type { Proposal, ProposalDetail, ProposalKind, ProposalPage, ProposalStatus } from "@/services/explorer-api/explorer-api.service";

const DAY_MS = 86_400_000;

export const OPEN_PROPOSAL = proposalOf(60, "Fund the community call series", "voting_period", "community_spend");
export const UNTITLED_PROPOSAL = proposalOf(59, null, "passed", "text");
export const DROPPED_PROPOSAL = { ...proposalOf(58, "Airdrop for everyone", "deposit_not_met", "text"), votingStartTime: null, votingEndTime: null };

const OLDER_PROPOSALS = Array.from({ length: 57 }, (_, index) => {
  const id = 57 - index;
  return proposalOf(id, `Mainnet upgrade ${id}`, "passed", "software_upgrade");
});

export const PROPOSALS: Proposal[] = [OPEN_PROPOSAL, UNTITLED_PROPOSAL, DROPPED_PROPOSAL, ...OLDER_PROPOSALS];

const STATUS_COUNTS = { voting_period: 1, deposit_period: 0, passed: 58, rejected: 0, failed: 0, deposit_not_met: 1 };

function listProposals(searchParams: URLSearchParams): { data: ProposalPage } {
  const status = searchParams.get("status");
  const kind = searchParams.get("kind");
  const before = Number(searchParams.get("before") ?? Infinity);
  const limit = Number(searchParams.get("limit"));
  const matches = PROPOSALS.filter(proposal => (!status || proposal.status === status) && (!kind || proposal.kind === kind) && proposal.id < before);
  const proposals = matches.slice(0, limit);

  return { data: { proposals, statusCounts: STATUS_COUNTS, nextCursor: matches.length > limit ? proposals[proposals.length - 1].id : null } };
}

const RULES = { quorum: "0.334000000000000000", threshold: "0.500000000000000000", vetoThreshold: "0.334000000000000000" };
const DEPOSITORS = ["akash1gp957czryfgyvxwn3tfnyy2f0t9g2p4pgkqfnw", "akash1qvsus5qg8yhre7k2c78xkkw4nvqqgev7gv6gj6"];

export const HOSTILE_DESCRIPTION = [
  "# Why upgrade",
  "| Item | Cost |\n| --- | --- |\n| Audits | 200,000 |",
  "<table><tr><td>Old style table</td></tr></table>",
  "[Discussion](https://github.com/akash-network/discussions/1) and [free tokens](javascript:document.title='owned')",
  "![Chart](https://tracker.example/chart.png)",
  "<img src='https://tracker.example/pixel.png' onerror=\"document.title='owned'\"><script>document.title='owned'</script>",
  "<picture><source srcset='https://tracker.example/wide.png 1x, javascript:alert(1) 2x'><img src='https://tracker.example/narrow.png' alt='Wide chart'></picture>",
  "<iframe src='https://tracker.example/frame'></iframe><video src='https://tracker.example/video.mp4' autoplay></video>"
].join("\n\n");

/** 20 of the 100 AKT bonded have voted, so 13.4 AKT are missing for the quorum. */
export const VOTING_PROPOSAL = detailOf(OPEN_PROPOSAL, {
  bondedTokens: "100000000",
  tallyRules: RULES,
  liveTally: { yes: "15000000", no: "5000000", noWithVeto: "0", abstain: "0", height: 30_074_000, time: "2026-12-22T18:00:00.000Z" },
  votes: { total: 12, yes: 12, no: 0, noWithVeto: 0, abstain: 0 }
});

const JUST_OPENED_PROPOSAL = detailOf({ ...PROPOSALS[4], status: "voting_period" });

export const PASSED_PROPOSAL = detailOf(PROPOSALS[3], {
  expedited: true,
  summary: HOSTILE_DESCRIPTION,
  bondedTokens: "100000000000000",
  tallyRules: { ...RULES, threshold: "0.667000000000000000" },
  finalTally: { yes: "45000000000000", no: "3000000000000", noWithVeto: "2000000000000", abstain: "10000000000000" },
  votes: { total: 202, yes: 180, no: 12, noWithVeto: 5, abstain: 5 },
  messages: [
    {
      type: "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade",
      content: { authority: "akash10d07y265gmmuvt4z0w9aw880jnsr700jhe7z0f", plan: { name: "v2.4.1", height: "29997935" } }
    }
  ]
});

const OLD_FAILED_PROPOSAL = detailOf(
  { ...PROPOSALS[59], status: "failed", proposer: null, submitHeight: null },
  { finalTally: { yes: "100000000000", no: "0", noWithVeto: "0", abstain: "0" }, tallyRules: RULES, failedReason: "insufficient community pool" }
);

export const PROPOSAL_RESPONSES = {
  "/explorer/v1/proposals": listProposals,
  ...Object.fromEntries(
    [VOTING_PROPOSAL, JUST_OPENED_PROPOSAL, detailOf(DROPPED_PROPOSAL), PASSED_PROPOSAL, OLD_FAILED_PROPOSAL].flatMap(proposal => [
      [`/explorer/v1/proposals/${proposal.id}`, { data: proposal }],
      [`/explorer/v1/proposals/${proposal.id}/votes`, listVotes],
      [`/explorer/v1/proposals/${proposal.id}/validator-votes`, { data: VALIDATOR_VOTES }],
      [
        `/explorer/v1/proposals/${proposal.id}/deposits`,
        {
          data: {
            deposits: DEPOSITORS.map((depositor, index) => ({
              depositor,
              height: 29_000_000 - index,
              datetime: null,
              amount: [{ denom: "uakt", amount: "1000000000" }]
            })),
            nextCursor: null
          }
        }
      ]
    ])
  )
};

function detailOf(proposal: Proposal, detail: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    ...proposal,
    summary: "Fund it",
    metadata: null,
    messages: [],
    expedited: false,
    failedReason: null,
    liveTally: null,
    bondedTokens: null,
    tallyRules: null,
    finalTally: null,
    votes: { total: 0, yes: 0, no: 0, noWithVeto: 0, abstain: 0 },
    ...detail
  };
}

function proposalOf(id: number, title: string | null, status: ProposalStatus, kind: ProposalKind): Proposal {
  const submittedAt = Date.UTC(2026, 11, 20) - (60 - id) * 7 * DAY_MS;

  return {
    id,
    title,
    status,
    kind,
    proposer: "akash1gp957czryfgyvxwn3tfnyy2f0t9g2p4pgkqfnw",
    submitHeight: 30_000_000 - (60 - id) * 100_000,
    submitTime: new Date(submittedAt).toISOString(),
    depositEndTime: new Date(submittedAt + 14 * DAY_MS).toISOString(),
    votingStartTime: new Date(submittedAt).toISOString(),
    votingEndTime: new Date(submittedAt + 7 * DAY_MS).toISOString(),
    totalDeposit: [{ denom: "uakt", amount: "2000000000" }]
  };
}
