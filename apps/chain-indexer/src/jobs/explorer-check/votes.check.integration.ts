import { fromHex, toBase64 } from "@cosmjs/encoding";
import { VoteOption } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryVotesRequest, QueryVotesResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, Blocks, IndexerState, Proposals, ProposalVotes, type WeightedVoteOption } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { VotesCheck } from "@src/jobs/explorer-check/votes.check";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const ALICE = "akash1alice";
const BOB = "akash1bob";
const FULL = "1.000000000000000000";
const { VOTE_OPTION_YES, VOTE_OPTION_NO, VOTE_OPTION_ABSTAIN } = VoteOption;

const DAYS_WITH_ONE_BLOCK = 20;
const HEIGHT = DAYS_WITH_ONE_BLOCK;

type ChainVotes = Record<number, Record<string, Array<{ option: VoteOption; weight: string }>>>;
type IndexVotes = Record<string, WeightedVoteOption[]>;

describe(VotesCheck.name, () => {
  it("compares the votes on a proposal in voting at the height the index reached", async () => {
    const { check, rpc, signal } = await setup({
      proposals: [{ id: 354, status: "voting_period", votes: { [ALICE]: [{ option: "yes", weight: FULL }], [BOB]: [{ option: "no", weight: FULL }] } }],
      chain: { 354: { [ALICE]: [{ option: VOTE_OPTION_YES, weight: FULL }], [BOB]: [{ option: VOTE_OPTION_NO, weight: FULL }] } }
    });

    expect(await check.run(signal)).toEqual({ status: "compared", height: HEIGHT, compared: 2, differences: [] });
    expect(rpc.abciQuery.mock.calls.map(([, , height]) => height)).toEqual([HEIGHT]);
  });

  it("finds a vote that differs and one that only a side has", async () => {
    const { check, signal } = await setup({
      proposals: [{ id: 354, status: "voting_period", votes: { [ALICE]: [{ option: "yes", weight: FULL }] } }],
      chain: { 354: { [ALICE]: [{ option: VOTE_OPTION_NO, weight: FULL }], [BOB]: [{ option: VOTE_OPTION_YES, weight: FULL }] } }
    });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: "proposal 354", field: ALICE, chain: "no 1", index: "yes 1" },
        { subject: "proposal 354", field: BOB, chain: "yes 1", index: null }
      ]
    });
  });

  it("takes a split vote for the same in any order and however its weights are written", async () => {
    const { check, signal } = await setup({
      proposals: [
        {
          id: 354,
          status: "voting_period",
          votes: {
            [ALICE]: [
              { option: "yes", weight: "0.7" },
              { option: "abstain", weight: "0.3" }
            ]
          }
        }
      ],
      chain: {
        354: {
          [ALICE]: [
            { option: VOTE_OPTION_ABSTAIN, weight: "0.300000000000000000" },
            { option: VOTE_OPTION_YES, weight: "0.700000000000000000" }
          ]
        }
      }
    });

    expect(await check.run(signal)).toMatchObject({ compared: 1, differences: [] });
  });

  it("checks a vote that ended within two weeks at the last block before its end, and no older one", async () => {
    const votes = { [ALICE]: [{ option: "yes" as const, weight: FULL }] };
    const chainVotes = { [ALICE]: [{ option: VOTE_OPTION_YES, weight: FULL }] };
    const { check, rpc, signal } = await setup({
      proposals: [
        { id: 351, status: "passed", votingEndTime: day(6), votes },
        { id: 352, status: "rejected", votingEndTime: new Date(day(6).getTime() + 1), votes },
        { id: 353, status: "passed", votingEndTime: day(15), votes },
        { id: 354, status: "passed", votingEndTime: null, votes }
      ],
      chain: { 352: chainVotes, 353: chainVotes }
    });

    expect(await check.run(signal)).toMatchObject({ compared: 2, differences: [] });
    expect(rpc.abciQuery.mock.calls.map(([, , height]) => height)).toEqual([6, 14]);
  });

  it("leaves out who voted, or voted again, in the block that counted the votes", async () => {
    const { check, signal } = await setup({
      proposals: [
        {
          id: 353,
          status: "passed",
          votingEndTime: day(15),
          votes: { [ALICE]: [{ option: "no", weight: FULL }], [BOB]: [{ option: "yes", weight: FULL }] },
          votedAt: 15
        }
      ],
      chain: { 353: { [ALICE]: [{ option: VOTE_OPTION_YES, weight: FULL }] } }
    });

    expect(await check.run(signal)).toMatchObject({ compared: 0, differences: [] });
  });

  it("waits while a replay rebuilds the votes", async () => {
    const { check, db, signal } = await setup({ proposals: [], chain: {} });
    await db.insert(IndexerState).values({ stream: "replay:gov", lastHeight: 10, updatedAt: new Date() });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "under-replay" });
  });

  function day(dayOfMonth: number): Date {
    return new Date(Date.UTC(2026, 11, dayOfMonth));
  }

  async function setup(input: { proposals: Array<typeof Proposals.$inferInsert & { votes: IndexVotes; votedAt?: number }>; chain: ChainVotes }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(ProposalVotes);
    await db.delete(Proposals);
    await db.delete(Accounts);
    await db.delete(Blocks);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: HEIGHT, updatedAt: new Date() });
    await db.insert(Blocks).values(
      Array.from({ length: HEIGHT }, (_, index) => ({
        height: index + 1,
        datetime: day(index + 1),
        hash: Buffer.from([index]),
        proposerAddress: "AA",
        txCount: 0
      }))
    );
    const accounts = await db
      .insert(Accounts)
      .values([{ address: ALICE }, { address: BOB }])
      .returning();
    for (const { votes, votedAt, ...proposal } of input.proposals) {
      await db.insert(Proposals).values(proposal);
      await db.insert(ProposalVotes).values(
        Object.entries(votes).map(([voter, options]) => ({
          proposalId: proposal.id,
          voterAccountId: accounts.find(({ address }) => address === voter)!.id,
          options,
          height: votedAt ?? 5
        }))
      );
    }

    const rpc = mock<RpcClientPool>();
    rpc.abciQuery.mockImplementation(async (_path, request) => {
      const { proposalId } = QueryVotesRequest.decode(fromHex(request));
      const votes = Object.entries(input.chain[Number(proposalId)] ?? {}).map(([voter, options]) => ({ proposalId, voter, options }));
      return mock<RpcAbciQueryResult["response"]>({ value: toBase64(QueryVotesResponse.encode(QueryVotesResponse.fromPartial({ votes })).finish()) });
    });

    return { check: new VotesCheck(db, new ChainStateReader(rpc, mock<LoggerService>())), db, rpc, signal: new AbortController().signal };
  }
});
