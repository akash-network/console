import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, ProposalDeposits, Proposals, ProposalVotes } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ProposalQueryService } from "@src/services/proposal-query/proposal-query.service";

describe(ProposalQueryService.name, () => {
  it("lists proposals newest first with their proposer, times and deposit", async () => {
    const { service } = await setup();

    const page = await service.list({ limit: 20 });

    expect(page.nextCursor).toBeNull();
    expect(page.proposals.map(proposal => proposal.id)).toEqual([3, 2, 1]);
    expect(page.proposals[2]).toEqual({
      id: 1,
      title: "Upgrade",
      status: "passed",
      proposer: "akash1proposer",
      submitHeight: 100,
      submitTime: "2026-11-01T00:00:00.000Z",
      depositEndTime: "2026-11-03T00:00:00.000Z",
      votingStartTime: "2026-11-02T00:00:00.000Z",
      votingEndTime: "2026-11-05T00:00:00.000Z",
      totalDeposit: [{ denom: "uakt", amount: "5000" }]
    });
    expect(page.proposals[0]).toMatchObject({ proposer: null, submitTime: null, votingEndTime: null, totalDeposit: [] });
  });

  it("pages through proposals and filters them by status", async () => {
    const { service } = await setup();

    const first = await service.list({ limit: 2 });
    const second = await service.list({ limit: 2, before: first.nextCursor! });

    expect([first.proposals.map(proposal => proposal.id), first.nextCursor]).toEqual([[3, 2], 2]);
    expect([second.proposals.map(proposal => proposal.id), second.nextCursor]).toEqual([[1], null]);
    expect((await service.list({ status: "voting_period", limit: 20 })).proposals.map(proposal => proposal.id)).toEqual([2]);
  });

  it("returns a proposal with its content, final tally and voters per option", async () => {
    const { service } = await setup();

    const proposal = await service.getById(1);

    expect(proposal).toMatchObject({
      id: 1,
      summary: "Upgrade the chain",
      metadata: "ipfs://meta",
      messages: [{ typeUrl: "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade" }],
      finalTally: { yes: "900", abstain: "0", no: "100", noWithVeto: "0" },
      votes: { total: 3, yes: 2, abstain: 0, no: 2, noWithVeto: 0 }
    });
  });

  it("serves no final tally until all of it is recorded, and zero votes for a proposal nobody voted on", async () => {
    const { service } = await setup();

    expect(await service.getById(2)).toMatchObject({ finalTally: null, votes: { total: 0, yes: 0, abstain: 0, no: 0, noWithVeto: 0 } });
  });

  it("returns null for a proposal that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getById(9)).toBeNull();
    expect(await service.listVotes(9, { limit: 20 })).toBeNull();
  });

  it("pages through each voter's latest vote, most recent first", async () => {
    const { service, voters } = await setup();

    const first = await service.listVotes(1, { limit: 2 });
    const second = await service.listVotes(1, { limit: 2, before: first!.nextCursor! });

    expect(first).toEqual({
      votes: [
        { voter: "akash1carol", options: [{ option: "no", weight: "1.000000000000000000" }], height: 130 },
        {
          voter: "akash1bob",
          options: [
            { option: "yes", weight: "0.500000000000000000" },
            { option: "no", weight: "0.500000000000000000" }
          ],
          height: 120
        }
      ],
      nextCursor: `120-${voters.bob}`
    });
    expect(second).toEqual({ votes: [{ voter: "akash1alice", options: [{ option: "yes", weight: "1.000000000000000000" }], height: 120 }], nextCursor: null });
    expect(await service.listVotes(2, { limit: 20 })).toEqual({ votes: [], nextCursor: null });
  });

  it("pages through a proposal's deposits newest first with their block time", async () => {
    const { service, voters } = await setup();

    const first = await service.listDeposits(1, { limit: 2 });
    const second = await service.listDeposits(1, { limit: 2, before: first!.nextCursor! });

    expect(first).toEqual({
      deposits: [
        { depositor: "akash1carol", amount: [{ denom: "uakt", amount: "300" }], height: 110, datetime: null },
        { depositor: "akash1bob", amount: [{ denom: "uakt", amount: "200" }], height: 100, datetime: "2026-11-01T00:00:00.000Z" }
      ],
      nextCursor: `100-${voters.bob}`
    });
    expect(second).toEqual({
      deposits: [{ depositor: "akash1alice", amount: [{ denom: "uakt", amount: "100" }], height: 100, datetime: "2026-11-01T00:00:00.000Z" }],
      nextCursor: null
    });
    expect(await service.listDeposits(2, { limit: 20 })).toEqual({ deposits: [], nextCursor: null });
    expect(await service.listDeposits(9, { limit: 20 })).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(ProposalDeposits);
    await db.delete(Blocks);
    await db.delete(ProposalVotes);
    await db.delete(Proposals);
    await db.delete(Accounts);

    const [proposer, alice, bob, carol] = await db
      .insert(Accounts)
      .values([{ address: "akash1proposer" }, { address: "akash1alice" }, { address: "akash1bob" }, { address: "akash1carol" }])
      .returning();
    await db.insert(Proposals).values([
      {
        id: 1,
        proposerAccountId: proposer.id,
        title: "Upgrade",
        summary: "Upgrade the chain",
        metadata: "ipfs://meta",
        messages: [{ typeUrl: "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade" }],
        status: "passed",
        submitTime: new Date("2026-11-01T00:00:00Z"),
        depositEndTime: new Date("2026-11-03T00:00:00Z"),
        votingStartTime: new Date("2026-11-02T00:00:00Z"),
        votingEndTime: new Date("2026-11-05T00:00:00Z"),
        totalDeposit: [{ denom: "uakt", amount: "5000" }],
        finalTallyYes: "900",
        finalTallyAbstain: "0",
        finalTallyNo: "100",
        finalTallyNoWithVeto: "0",
        submitHeight: 100
      },
      { id: 2, status: "voting_period", submitHeight: 200, finalTallyYes: "1" },
      { id: 3, status: "deposit_period", submitHeight: 300 }
    ]);
    await db.insert(ProposalVotes).values([
      { proposalId: 1, voterAccountId: alice.id, options: [{ option: "yes", weight: "1.000000000000000000" }], height: 120 },
      {
        proposalId: 1,
        voterAccountId: bob.id,
        options: [
          { option: "yes", weight: "0.500000000000000000" },
          { option: "no", weight: "0.500000000000000000" }
        ],
        height: 120
      },
      { proposalId: 1, voterAccountId: carol.id, options: [{ option: "no", weight: "1.000000000000000000" }], height: 130 }
    ]);

    await db.insert(Blocks).values({ height: 100, datetime: new Date("2026-11-01T00:00:00Z"), hash: Buffer.from("aa", "hex"), proposerAddress: "P", txCount: 1 });
    await db.insert(ProposalDeposits).values([
      { proposalId: 1, depositorAccountId: alice.id, amount: [{ denom: "uakt", amount: "100" }], height: 100 },
      { proposalId: 1, depositorAccountId: bob.id, amount: [{ denom: "uakt", amount: "200" }], height: 100 },
      { proposalId: 1, depositorAccountId: carol.id, amount: [{ denom: "uakt", amount: "300" }], height: 110 }
    ]);

    return { service: new ProposalQueryService(db), voters: { alice: alice.id, bob: bob.id } };
  }
});
