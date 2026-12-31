import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { ProposalDetail, ProposalSummary } from "@src/http-schemas/proposals.schema";
import { ProposalQueryService } from "@src/services/proposal-query/proposal-query.service";
import { ProposalVotesService } from "@src/services/proposal-votes/proposal-votes.service";

describe("proposalsRouter", () => {
  it("lists proposals with the default page size and passes on a status and cursor", async () => {
    const { app, proposalQuery } = setup();
    const proposal = buildSummary();
    const statusCounts = { deposit_period: 0, voting_period: 1, passed: 6, rejected: 0, failed: 0, deposit_not_met: 0 };
    proposalQuery.list.mockResolvedValue({ proposals: [proposal], statusCounts, nextCursor: 7 });

    const response = await app.request("/v1/proposals");
    await app.request("/v1/proposals?status=passed&kind=text&limit=100&before=8");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { proposals: [proposal], statusCounts, nextCursor: 7 } });
    expect(proposalQuery.list.mock.calls).toEqual([[{ limit: 20 }], [{ status: "passed", kind: "text", limit: 100, before: 8 }]]);
  });

  it("rejects an unknown status, kind, page size or cursor", async () => {
    const { app, proposalQuery } = setup();

    expect((await app.request("/v1/proposals?status=open")).status).toBe(400);
    expect((await app.request("/v1/proposals?kind=poetry")).status).toBe(400);
    expect((await app.request("/v1/proposals?limit=101")).status).toBe(400);
    expect((await app.request("/v1/proposals?before=0")).status).toBe(400);
    expect((await app.request("/v1/proposals?before=x")).status).toBe(400);
    expect((await app.request(`/v1/proposals?before=${Number.MAX_SAFE_INTEGER + 2}`)).status).toBe(400);
    expect(proposalQuery.list).not.toHaveBeenCalled();
  });

  it("returns a proposal by id and 404 for one that is not indexed", async () => {
    const { app, proposalQuery } = setup();
    const proposal: ProposalDetail = {
      ...buildSummary(),
      summary: "Upgrade the chain",
      metadata: null,
      messages: [{ type: "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade", content: { plan: { height: "100" } } }],
      finalTally: null,
      votes: { total: 1, yes: 1, abstain: 0, no: 0, noWithVeto: 0 }
    };
    proposalQuery.getById.mockImplementation(async id => (id === 7 ? proposal : null));

    const found = await app.request("/v1/proposals/7");
    const missing = await app.request("/v1/proposals/8");

    expect(await found.json()).toEqual({ data: proposal });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ code: "not_found" }));
  });

  it("rejects an id that is not a positive integer", async () => {
    const { app, proposalQuery, proposalVotes } = setup();

    expect((await app.request("/v1/proposals/0")).status).toBe(400);
    expect((await app.request("/v1/proposals/1.5")).status).toBe(400);
    expect((await app.request("/v1/proposals/abc/votes")).status).toBe(400);
    expect(proposalQuery.getById).not.toHaveBeenCalled();
    expect(proposalVotes.list).not.toHaveBeenCalled();
  });

  it("lists a proposal's votes with the default page size and passes on a cursor", async () => {
    const { app, proposalVotes } = setup();
    const votes = [{ voter: "akash1alice", options: [{ option: "yes" as const, weight: "1" }], height: 120, datetime: null, txHash: "AB" }];
    proposalVotes.list.mockResolvedValue({ votes, nextCursor: "120-4" });

    const response = await app.request("/v1/proposals/7/votes");
    await app.request("/v1/proposals/7/votes?limit=5&before=120-4&option=no");

    expect(await response.json()).toEqual({ data: { votes, nextCursor: "120-4" } });
    expect(proposalVotes.list.mock.calls).toEqual([
      [7, { limit: 50 }],
      [7, { limit: 5, before: "120-4", option: "no" }]
    ]);
  });

  it("returns 404 for the votes of a proposal that is not indexed and rejects a malformed cursor", async () => {
    const { app, proposalVotes } = setup();
    proposalVotes.list.mockResolvedValue(null);

    const missing = await app.request("/v1/proposals/9/votes");

    expect(missing.status).toBe(404);
    expect((await app.request("/v1/proposals/9/votes?option=maybe")).status).toBe(400);
    expect((await app.request("/v1/proposals/9/votes?before=120")).status).toBe(400);
    expect((await app.request("/v1/proposals/9/votes?before=120-2147483648")).status).toBe(400);
    expect((await app.request("/v1/proposals/9/votes?before=120-2147483647")).status).toBe(404);
  });

  it("lists each validator's vote and answers 404 for an unknown proposal", async () => {
    const { app, proposalVotes } = setup();
    const votes = [
      { operatorAddress: "akashvaloper1a", accountAddress: "akash1a", moniker: "A", avatarUrl: null, status: "bonded" as const, tokens: "5", vote: null }
    ];
    proposalVotes.listByValidator.mockImplementation(async id => (id === 7 ? votes : null));

    expect(await (await app.request("/v1/proposals/7/validator-votes")).json()).toEqual({ data: votes });
    expect((await app.request("/v1/proposals/9/validator-votes")).status).toBe(404);
  });

  it("lists a proposal's deposits with the default page size, passes on a cursor and answers 404 for an unknown proposal", async () => {
    const { app, proposalQuery } = setup();
    const deposits = [{ depositor: "akash1alice", amount: [{ denom: "uakt", amount: "5000" }], height: 120, datetime: null }];
    proposalQuery.listDeposits.mockImplementation(async id => (id === 7 ? { deposits, nextCursor: "120-4" } : null));

    const response = await app.request("/v1/proposals/7/deposits");
    await app.request("/v1/proposals/7/deposits?limit=100&before=120-4");
    const missing = await app.request("/v1/proposals/9/deposits");

    expect(await response.json()).toEqual({ data: { deposits, nextCursor: "120-4" } });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(expect.objectContaining({ message: "Proposal not found" }));
    expect(proposalQuery.listDeposits.mock.calls).toEqual([
      [7, { limit: 50 }],
      [7, { limit: 100, before: "120-4" }],
      [9, { limit: 50 }]
    ]);
  });

  it("rejects a malformed deposits page size or cursor", async () => {
    const { app, proposalQuery } = setup();

    expect((await app.request("/v1/proposals/7/deposits?limit=101")).status).toBe(400);
    expect((await app.request("/v1/proposals/7/deposits?before=120")).status).toBe(400);
    expect((await app.request("/v1/proposals/0/deposits")).status).toBe(400);
    expect(proposalQuery.listDeposits).not.toHaveBeenCalled();
  });

  function setup() {
    const proposalQuery = mock<ProposalQueryService>();
    const proposalVotes = mock<ProposalVotesService>();
    container.registerInstance(ProposalVotesService, proposalVotes);
    container.registerInstance(ProposalQueryService, proposalQuery);
    return { app: createApp("api"), proposalQuery, proposalVotes };
  }

  function buildSummary(): ProposalSummary {
    return {
      id: 7,
      title: "Upgrade",
      kind: "software_upgrade",
      status: "passed",
      proposer: "akash1proposer",
      submitHeight: 100,
      submitTime: "2026-11-01T00:00:00.000Z",
      depositEndTime: null,
      votingStartTime: null,
      votingEndTime: null,
      totalDeposit: [{ denom: "uakt", amount: "5000" }]
    };
  }
});
