import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Messages, MessageTypes, Proposals, ProposalVotes, Transactions, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ProposalVotesService } from "@src/services/proposal-votes/proposal-votes.service";

const YES = [{ option: "yes" as const, weight: "1.000000000000000000" }];
const NO = [{ option: "no" as const, weight: "1.000000000000000000" }];
const SPLIT = [
  { option: "yes" as const, weight: "0.500000000000000000" },
  { option: "no" as const, weight: "0.500000000000000000" }
];

describe(ProposalVotesService.name, () => {
  it("pages through each voter's latest vote, most recent first, with its time and transaction", async () => {
    const { service, accountIds, insertVoteTx } = await setup();
    await insertVoteTx({ height: 130, index: 0, hash: "ab", voter: "akash1carol" });

    const first = await service.list(1, { limit: 2 });
    const second = await service.list(1, { limit: 2, before: first!.nextCursor! });

    expect(first).toEqual({
      votes: [
        { voter: "akash1carol", options: NO, height: 130, datetime: "2026-11-02T00:00:00.000Z", txHash: "AB" },
        { voter: "akash1bob", options: SPLIT, height: 120, datetime: null, txHash: null }
      ],
      nextCursor: `120-${accountIds.bob}`
    });
    expect(second).toEqual({ votes: [{ voter: "akash1alice", options: YES, height: 120, datetime: null, txHash: null }], nextCursor: null });
    expect(await service.list(2, { limit: 20 })).toEqual({ votes: [], nextCursor: null });
  });

  it("lists the votes that give weight to an option, split ones included", async () => {
    const { service } = await setup();

    const votersOf = async (option: "yes" | "no" | "abstain") => (await service.list(1, { limit: 20, option }))?.votes.map(vote => vote.voter);

    expect(await votersOf("yes")).toEqual(["akash1bob", "akash1alice"]);
    expect(await votersOf("no")).toEqual(["akash1carol", "akash1bob"]);
    expect(await votersOf("abstain")).toEqual([]);
  });

  it("takes the last successful transaction in which the voter voted on that proposal", async () => {
    const { service, insertVoteTx } = await setup();
    await insertVoteTx({ height: 130, index: 0, hash: "00", voter: "akash1carol" });
    await insertVoteTx({ height: 130, index: 1, hash: "01", voter: "akash1carol", type: "/cosmos.gov.v1beta1.MsgVoteWeighted" });
    await insertVoteTx({ height: 130, index: 2, hash: "02", voter: "akash1carol", code: 5 });
    await insertVoteTx({ height: 130, index: 3, hash: "03", voter: "akash1alice" });
    await insertVoteTx({ height: 130, index: 4, hash: "04", voter: "akash1carol", proposalId: "2" });
    await insertVoteTx({ height: 130, index: 5, hash: "05", voter: "akash1carol", type: "/cosmos.gov.v1.MsgDeposit" });
    await insertVoteTx({ height: 131, index: 0, hash: "06", voter: "akash1carol" });

    expect((await service.list(1, { limit: 1 }))?.votes[0].txHash).toBe("01");
  });

  it("lists the bonded validators and any other that voted, by voting power, with their vote", async () => {
    const { service, insertVoteTx, db } = await setup();
    await db.insert(Validators).values([
      { operatorAddress: "akashvaloper1bob", accountAddress: "akash1bob", moniker: "Bob", status: "unbonded", tokens: "50" },
      {
        operatorAddress: "akashvaloper1carol",
        accountAddress: "akash1carol",
        moniker: "Carol",
        status: "bonded",
        tokens: "900",
        keybaseAvatarUrl: "https://a/b"
      },
      { operatorAddress: "akashvaloper1dave", accountAddress: "akash1dave", moniker: "Dave", status: "bonded", tokens: "1000" },
      { operatorAddress: "akashvaloper1erin", accountAddress: "akash1erin", moniker: "Erin", status: "unbonded", tokens: "2000" },
      { operatorAddress: "akashvaloper1alice", accountAddress: "akash1alice", moniker: "Alice" }
    ]);
    await insertVoteTx({ height: 130, index: 0, hash: "ab", voter: "akash1carol" });

    const votes = await service.listByValidator(1);

    expect(votes?.map(({ moniker, vote }) => [moniker, vote?.options ?? null])).toEqual([
      ["Dave", null],
      ["Carol", NO],
      ["Bob", SPLIT],
      ["Alice", YES]
    ]);
    expect(votes?.[1]).toEqual({
      operatorAddress: "akashvaloper1carol",
      accountAddress: "akash1carol",
      moniker: "Carol",
      avatarUrl: "https://a/b",
      status: "bonded",
      tokens: "900",
      vote: { options: NO, height: 130, datetime: "2026-11-02T00:00:00.000Z", txHash: "AB" }
    });
    expect((await service.listByValidator(2))?.map(({ moniker, vote }) => [moniker, vote])).toEqual([
      ["Dave", null],
      ["Carol", null]
    ]);
  });

  it("returns null for a proposal that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.list(9, { limit: 20 })).toBeNull();
    expect(await service.listByValidator(9)).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [Messages, Transactions, Blocks, ProposalVotes, Proposals, Validators, Accounts]) {
      await db.delete(table);
    }

    const [alice, bob, carol] = await db
      .insert(Accounts)
      .values([{ address: "akash1alice" }, { address: "akash1bob" }, { address: "akash1carol" }])
      .returning();
    await db.insert(Proposals).values([
      { id: 1, status: "passed", submitHeight: 100 },
      { id: 2, status: "voting_period", submitHeight: 200 }
    ]);
    await db.insert(ProposalVotes).values([
      { proposalId: 1, voterAccountId: alice.id, options: YES, height: 120 },
      { proposalId: 1, voterAccountId: bob.id, options: SPLIT, height: 120 },
      { proposalId: 1, voterAccountId: carol.id, options: NO, height: 130 }
    ]);
    await db.insert(Blocks).values({ height: 130, datetime: new Date("2026-11-02T00:00:00Z"), hash: Buffer.from([1]), proposerAddress: "P", txCount: 1 });

    const insertVoteTx = async (tx: { height: number; index: number; hash: string; voter: string; code?: number; proposalId?: string; type?: string }) => {
      const { height, index, hash, voter, code = 0, proposalId = "1", type = "/cosmos.gov.v1.MsgVote" } = tx;
      const [messageType] = await db.insert(MessageTypes).values({ type }).onConflictDoUpdate({ target: MessageTypes.type, set: { type } }).returning();
      await db.insert(Transactions).values({ height, index, hash: Buffer.from(hash, "hex"), code, gasUsed: 1, gasWanted: 1, fee: [] });
      await db.insert(Messages).values({ height, txIndex: index, index: 0, typeId: messageType.id, body: { proposalId, voter, option: 3 } });
    };

    return { service: new ProposalVotesService(db), db, accountIds: { bob: bob.id }, insertVoteTx };
  }
});
