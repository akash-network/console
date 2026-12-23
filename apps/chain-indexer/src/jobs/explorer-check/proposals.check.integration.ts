import { toBase64 } from "@cosmjs/encoding";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, IndexerState, Proposals } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import { ProposalsCheck } from "@src/jobs/explorer-check/proposals.check";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const HEIGHT = 5_000;
const REACHED_AT = new Date("2026-12-20T12:00:00Z");
const VOTE_ENDED_LONG_AGO = "2026-12-01T00:00:00Z";
const { PROPOSAL_STATUS_PASSED, PROPOSAL_STATUS_VOTING_PERIOD, PROPOSAL_STATUS_REJECTED } = ProposalStatus;

interface ChainProposal {
  id: number;
  status: ProposalStatus;
  deposit?: string;
  yes?: string;
  votingEndsAt?: string;
}

describe(ProposalsCheck.name, () => {
  it("passes when the status, deposit and tally of every proposal match", async () => {
    const { check, rpc, signal } = await setup({
      index: [
        { id: 1, status: "passed", totalDeposit: [{ denom: "uakt", amount: "5" }], ...tally("70") },
        { id: 2, status: "voting_period", totalDeposit: null }
      ],
      chain: [
        { id: 1, status: PROPOSAL_STATUS_PASSED, deposit: "5", yes: "70", votingEndsAt: VOTE_ENDED_LONG_AGO },
        { id: 2, status: PROPOSAL_STATUS_VOTING_PERIOD, votingEndsAt: "2026-12-25T00:00:00Z" }
      ]
    });

    expect(await check.run(signal)).toEqual({ status: "compared", height: HEIGHT, compared: 2, differences: [] });
    expect(rpc.abciQuery).toHaveBeenCalledWith("/cosmos.gov.v1.Query/Proposals", expect.any(String), HEIGHT);
  });

  it("finds a status, a deposit and a tally that differ", async () => {
    const { check, signal } = await setup({
      index: [
        { id: 1, status: "voting_period", totalDeposit: [{ denom: "uakt", amount: "3" }] },
        { id: 2, status: "passed", ...tally("60") }
      ],
      chain: [
        { id: 1, status: PROPOSAL_STATUS_REJECTED, deposit: "5" },
        { id: 2, status: PROPOSAL_STATUS_PASSED, yes: "70", votingEndsAt: VOTE_ENDED_LONG_AGO }
      ]
    });

    expect(await check.run(signal)).toMatchObject({
      differences: [
        { subject: "proposal 1", field: "status", chain: "rejected", index: "voting_period" },
        { subject: "proposal 1", field: "deposit", chain: "5uakt", index: "3uakt" },
        {
          subject: "proposal 2",
          field: "tally",
          chain: "yes 70, abstain 0, no 0, no with veto 0",
          index: "yes 60, abstain 0, no 0, no with veto 0"
        }
      ]
    });
  });

  it("gives the final tally an hour to arrive after the vote", async () => {
    const index = [{ id: 1, status: "passed" as const }];
    const chain = { id: 1, status: PROPOSAL_STATUS_PASSED, yes: "70" };

    const soonAfter = await setup({ index, chain: [{ ...chain, votingEndsAt: "2026-12-20T11:00:00Z" }] });
    expect(await soonAfter.check.run(soonAfter.signal)).toMatchObject({ differences: [] });

    const later = await setup({ index, chain: [{ ...chain, votingEndsAt: "2026-12-20T10:59:59Z" }] });
    expect(await later.check.run(later.signal)).toMatchObject({ differences: [{ subject: "proposal 1", field: "tally", index: null }] });
  });

  it("finds a proposal only one side knows, except one that failed for want of a deposit", async () => {
    const { check, signal } = await setup({
      index: [
        { id: 1, status: "failed" },
        { id: 2, status: "deposit_period" }
      ],
      chain: [{ id: 3, status: PROPOSAL_STATUS_VOTING_PERIOD, deposit: "5" }]
    });

    expect(await check.run(signal)).toMatchObject({
      compared: 2,
      differences: [
        { subject: "proposal 3", field: "status", chain: "voting_period", index: null },
        { subject: "proposal 3", field: "deposit", chain: "5uakt", index: null },
        { subject: "proposal 2", field: "status", chain: null, index: "deposit_period" },
        { subject: "proposal 2", field: "deposit", chain: null, index: "" }
      ]
    });
  });

  it("waits while a replay rebuilds the proposals", async () => {
    const { check, db, signal } = await setup({ index: [{ id: 1, status: "passed" }], chain: [] });
    await db.insert(IndexerState).values({ stream: "replay:gov", lastHeight: 10, updatedAt: new Date() });

    expect(await check.run(signal)).toEqual({ status: "skipped", reason: "under-replay" });
  });

  function tally(yes: string) {
    return { finalTallyYes: yes, finalTallyAbstain: "0", finalTallyNo: "0", finalTallyNoWithVeto: "0" };
  }

  async function setup(input: { index: Array<typeof Proposals.$inferInsert>; chain: ChainProposal[] }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(Proposals);
    await db.delete(Blocks);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: HEIGHT, updatedAt: new Date() });
    await db.insert(Blocks).values({ height: HEIGHT, datetime: REACHED_AT, hash: Buffer.from("aa", "hex"), proposerAddress: "AA", txCount: 0 });
    await db.insert(Proposals).values(input.index);

    const rpc = mock<RpcClientPool>();
    const proposals = input.chain.map(({ id, status, deposit, yes, votingEndsAt }) => ({
      id: BigInt(id),
      status,
      totalDeposit: deposit ? [{ denom: "uakt", amount: deposit }] : [],
      finalTallyResult: { yesCount: yes ?? "0", abstainCount: "0", noCount: "0", noWithVetoCount: "0" },
      votingEndTime: votingEndsAt ? { seconds: BigInt(Date.parse(votingEndsAt) / 1_000), nanos: 0 } : undefined
    }));
    rpc.abciQuery.mockResolvedValue(
      mock<RpcAbciQueryResult["response"]>({ value: toBase64(QueryProposalsResponse.encode(QueryProposalsResponse.fromPartial({ proposals })).finish()) })
    );

    return { check: new ProposalsCheck(db, new ChainStateReader(rpc, mock<LoggerService>())), db, rpc, signal: new AbortController().signal };
  }
});
