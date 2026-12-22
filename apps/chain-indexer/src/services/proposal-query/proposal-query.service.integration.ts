import { toBase64 } from "@cosmjs/encoding";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, BalanceChanges, Blocks, ProposalDeposits, Proposals, ProposalVotes } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import type { NetworkInfoRepository, NetworkInfoSnapshot } from "@src/services/network-info/network-info.repository";
import { ProposalQueryService } from "@src/services/proposal-query/proposal-query.service";

const BONDED_POOL_ADDRESS = "akash1fl48vsnmsdzcv85q5d2q4z5ajdha8yu3cqygqd";

describe(ProposalQueryService.name, () => {
  it("lists proposals newest first with their proposer, times and deposit", async () => {
    const { service } = await setup();

    const page = await service.list({ limit: 20 });

    expect(page.nextCursor).toBeNull();
    expect(page.proposals.map(proposal => proposal.id)).toEqual([3, 2, 1]);
    expect(page.proposals[2]).toEqual({
      id: 1,
      title: "Upgrade",
      kind: "software_upgrade",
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

  it("reads the title and summary of a v1beta1 proposal from its content", async () => {
    const { service, insertProposal, encode } = await setup();
    const content = { title: "Fund events", description: "Go to more events" };
    await insertProposal({ id: 4, messages: encode("/cosmos.gov.v1beta1.TextProposal", content) });

    expect((await service.list({ limit: 1 })).proposals[0]).toMatchObject({ id: 4, title: "Fund events", kind: "text" });
    expect(await service.getById(4)).toMatchObject({
      title: "Fund events",
      summary: "Go to more events",
      messages: [{ type: "/cosmos.gov.v1beta1.TextProposal", content }]
    });
  });

  it.each([
    ["/cosmos.gov.v1beta1.TextProposal", "text"],
    ["/cosmos.distribution.v1beta1.CommunityPoolSpendProposal", "community_spend"],
    ["/cosmos.distribution.v1beta1.MsgCommunityPoolSpend", "community_spend"],
    ["/cosmos.params.v1beta1.ParameterChangeProposal", "parameter_change"],
    ["/akash.sink.v1.MsgUpdateParams", "parameter_change"],
    ["/cosmos.upgrade.v1beta1.CancelSoftwareUpgradeProposal", "software_upgrade"],
    ["/ibc.core.client.v1.MsgRecoverClient", "ibc_client"],
    ["/cosmwasm.wasm.v1.MsgInstantiateContract", "contract"],
    ["/cosmos.bank.v1beta1.MsgSend", "other"]
  ] as const)("lists a proposal of %s as %s, stored as a list or alone", async (typeUrl, kind) => {
    const { service, insertProposal } = await setup();
    await insertProposal({ id: 4, messages: { typeUrl } });
    await insertProposal({ id: 5, messages: [{ typeUrl }] });

    const { proposals } = await service.list({ kind, limit: 2 });

    expect(proposals.map(proposal => [proposal.id, proposal.kind])).toEqual([
      [5, kind],
      [4, kind]
    ]);
  });

  it("lists a proposal without messages as text, and one whose messages were not stored as other", async () => {
    const { service, insertProposal } = await setup();
    await insertProposal({ id: 4, messages: [] });
    await insertProposal({ id: 5, messages: null });

    expect((await service.list({ limit: 2 })).proposals.map(proposal => proposal.kind)).toEqual(["other", "text"]);
  });

  it("tells a proposal that never reached voting from one that passed but could not be executed", async () => {
    const { service, insertProposal, voters } = await setup();
    await insertProposal({ id: 4, status: "failed" });
    await insertProposal({ id: 5, status: "failed", votingStartTime: new Date("2026-11-02T00:00:00Z") });
    await insertProposal({ id: 6, status: "failed" }, [voters.alice]);

    const { statusCounts } = await service.list({ status: "passed", limit: 1 });

    expect((await service.list({ status: "deposit_not_met", limit: 20 })).proposals.map(proposal => proposal.id)).toEqual([4]);
    expect((await service.list({ status: "failed", limit: 20 })).proposals.map(proposal => proposal.id)).toEqual([6, 5]);
    expect((await service.getById(4))?.status).toBe("deposit_not_met");
    expect(statusCounts).toEqual({ deposit_period: 1, voting_period: 1, passed: 1, rejected: 0, failed: 2, deposit_not_met: 1 });
  });

  it("returns a proposal with its content, final tally and voters per option", async () => {
    const { service } = await setup();

    const proposal = await service.getById(1);

    expect(proposal).toMatchObject({
      id: 1,
      summary: "Upgrade the chain",
      metadata: "ipfs://meta",
      messages: [{ type: "/cosmos.upgrade.v1beta1.MsgSoftwareUpgrade", content: null }],
      finalTally: { yes: "900", abstain: "0", no: "100", noWithVeto: "0" },
      votes: { total: 3, yes: 2, abstain: 0, no: 2, noWithVeto: 0 }
    });
  });

  it("serves no final tally until all of it is recorded, and zero votes for a proposal nobody voted on", async () => {
    const { service } = await setup();

    expect(await service.getById(2)).toMatchObject({ finalTally: null, votes: { total: 0, yes: 0, abstain: 0, no: 0, noWithVeto: 0 } });
  });

  it("returns the stake that was bonded in the last block before voting ended", async () => {
    const { service, insertBondedStake } = await setup();
    await insertBondedStake([
      { height: 100, balance: "1000" },
      { height: 110, balance: "2000" },
      { height: 110, eventIndex: 1, balance: "2500" },
      { height: 111, balance: "3000" }
    ]);

    expect((await service.getById(1))?.bondedTokens).toBe("2500");
  });

  it("returns no bonded stake for a vote older than the balance ledger, nor for one without a tally", async () => {
    const { service, insertBondedStake, insertProposal } = await setup();
    await insertProposal({ id: 4, votingEndTime: new Date("2026-11-05T00:00:00Z") });
    await insertBondedStake([{ height: 100, balance: "1000", reason: "genesis" }]);

    expect((await service.getById(1))?.bondedTokens).toBeNull();
    await insertBondedStake([{ height: 110, balance: "2000" }]);
    expect((await service.getById(4))?.bondedTokens).toBeNull();
  });

  it("returns the stake bonded now while voting is open, and the rules of an expedited vote", async () => {
    const { service, networkInfo, insertProposal } = await setup();
    const gov = { quorum: "0.334", threshold: "0.5", expedited_threshold: "0.667", veto_threshold: "0.335" };
    networkInfo.findLatest.mockResolvedValue(mock<NetworkInfoSnapshot>({ bondedTokens: "7000", params: { gov } }));
    await insertProposal({ id: 4, status: "voting_period", expedited: true });
    await insertProposal({ id: 5, status: "failed", failedReason: "out of gas" });

    expect(await service.getById(4)).toMatchObject({
      bondedTokens: "7000",
      expedited: true,
      failedReason: null,
      tallyRules: { quorum: "0.334", threshold: "0.667", vetoThreshold: "0.335" }
    });
    expect(await service.getById(5)).toMatchObject({ bondedTokens: null, expedited: null, failedReason: "out of gas", tallyRules: { threshold: "0.5" } });
  });

  it("returns no bonded stake or rules until the network info was read", async () => {
    const { service } = await setup();

    expect(await service.getById(2)).toMatchObject({ bondedTokens: null, tallyRules: null });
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
    await db.delete(BalanceChanges);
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

    await db
      .insert(Blocks)
      .values({ height: 100, datetime: new Date("2026-11-01T00:00:00Z"), hash: Buffer.from("aa", "hex"), proposerAddress: "P", txCount: 1 });
    await db.insert(ProposalDeposits).values([
      { proposalId: 1, depositorAccountId: alice.id, amount: [{ denom: "uakt", amount: "100" }], height: 100 },
      { proposalId: 1, depositorAccountId: bob.id, amount: [{ denom: "uakt", amount: "200" }], height: 100 },
      { proposalId: 1, depositorAccountId: carol.id, amount: [{ denom: "uakt", amount: "300" }], height: 110 }
    ]);

    const registry = container.resolve(TYPE_REGISTRY);
    const encode = (typeUrl: string, value: object) => ({ typeUrl, value: toBase64(registry.encode({ typeUrl, value })) });
    const insertProposal = async (proposal: Partial<typeof Proposals.$inferInsert> & { id: number }, voterIds: number[] = []) => {
      await db.insert(Proposals).values({ status: "passed", submitHeight: 400, ...proposal });
      for (const voterAccountId of voterIds) {
        await db
          .insert(ProposalVotes)
          .values({ proposalId: proposal.id, voterAccountId, options: [{ option: "yes", weight: "1.000000000000000000" }], height: 140 });
      }
    };

    const insertBondedStake = async (
      changes: { height: number; balance: string; eventIndex?: number; reason?: typeof BalanceChanges.$inferInsert.reason }[]
    ) => {
      const [pool] = await db
        .insert(Accounts)
        .values({ address: BONDED_POOL_ADDRESS })
        .onConflictDoUpdate({ target: Accounts.address, set: { address: BONDED_POOL_ADDRESS } })
        .returning();
      for (const { height, balance, eventIndex = 0, reason = "staking" } of changes) {
        const datetime = new Date(height > 110 ? "2026-11-05T00:00:01Z" : "2026-11-05T00:00:00Z");
        await db
          .insert(Blocks)
          .values({ height, datetime, hash: Buffer.from([height]), proposerAddress: "P", txCount: 0 })
          .onConflictDoNothing();
        await db.insert(BalanceChanges).values({ accountId: pool.id, denom: "uakt", delta: "1", balanceAfter: balance, reason, height, eventIndex });
      }
    };
    const networkInfo = mock<NetworkInfoRepository>();
    networkInfo.findLatest.mockResolvedValue(null);

    return {
      service: new ProposalQueryService(db, registry, networkInfo),
      networkInfo,
      voters: { alice: alice.id, bob: bob.id },
      insertProposal,
      insertBondedStake,
      encode
    };
  }
});
