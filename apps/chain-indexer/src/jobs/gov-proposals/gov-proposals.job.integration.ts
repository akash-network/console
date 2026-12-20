import { fromHex, toBase64 } from "@cosmjs/encoding";
import type { Proposal } from "cosmjs-types/cosmos/gov/v1/gov";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsRequest, QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Proposals } from "@src/db/schema";
import { PROPOSALS_PATH } from "@src/gov/gov-proposal-query";
import { GovProposalsJob } from "@src/jobs/gov-proposals/gov-proposals.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const TIP_HEIGHT = 24_000_000;
const DEPOSIT_END = { seconds: 1_793_000_000n, nanos: 0 };
const VOTING_START = { seconds: 1_792_000_000n, nanos: 0 };
const VOTING_END = { seconds: 1_792_604_800n, nanos: 0 };
const TALLY = { yesCount: "900", abstainCount: "50", noCount: "40", noWithVetoCount: "10" };

describe(GovProposalsJob.name, () => {
  it("fills the times and final tallies of the proposals still in chain state, reading every page at the tip", async () => {
    const { job, rpc, readProposals } = await setup({
      stored: [
        { id: 1, status: "passed" },
        { id: 2, status: "failed" },
        { id: 3, status: "voting_period" }
      ],
      pages: [
        [chainProposal({ id: 1n, status: ProposalStatus.PROPOSAL_STATUS_PASSED, finalTallyResult: TALLY })],
        [chainProposal({ id: 3n, status: ProposalStatus.PROPOSAL_STATUS_VOTING_PERIOD })]
      ]
    });

    await job.run(new AbortController().signal);

    expect(await readProposals()).toEqual([
      {
        id: 1,
        depositEndTime: new Date(1_793_000_000_000),
        votingStartTime: new Date(1_792_000_000_000),
        votingEndTime: new Date(1_792_604_800_000),
        finalTallyYes: "900",
        finalTallyAbstain: "50",
        finalTallyNo: "40",
        finalTallyNoWithVeto: "10"
      },
      {
        id: 2,
        depositEndTime: null,
        votingStartTime: null,
        votingEndTime: null,
        finalTallyYes: null,
        finalTallyAbstain: null,
        finalTallyNo: null,
        finalTallyNoWithVeto: null
      },
      {
        id: 3,
        depositEndTime: new Date(1_793_000_000_000),
        votingStartTime: new Date(1_792_000_000_000),
        votingEndTime: new Date(1_792_604_800_000),
        finalTallyYes: null,
        finalTallyAbstain: null,
        finalTallyNo: null,
        finalTallyNoWithVeto: null
      }
    ]);
    expect(rpc.abciQuery).toHaveBeenCalledTimes(2);
    expect(rpc.abciQuery.mock.calls.map(([path, , height]) => [path, height])).toEqual([
      [PROPOSALS_PATH, TIP_HEIGHT],
      [PROPOSALS_PATH, TIP_HEIGHT]
    ]);
    expect(QueryProposalsRequest.decode(fromHex(rpc.abciQuery.mock.calls[1][1])).pagination?.key).toEqual(new Uint8Array([1]));
  });

  it("reports how many proposals it updated and how many the chain no longer holds", async () => {
    const { job, logger } = await setup({
      stored: [
        { id: 1, status: "passed" },
        { id: 2, status: "failed" }
      ],
      pages: [[chainProposal({ id: 1n, status: ProposalStatus.PROPOSAL_STATUS_PASSED, finalTallyResult: TALLY })]]
    });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "GOV_PROPOSALS_RECONCILED", height: TIP_HEIGHT, pending: 2, updated: 1, notInState: 1 });
  });

  it("holds a final tally back until the index has the proposal ended too", async () => {
    const { job, readProposals } = await setup({
      stored: [{ id: 5, status: "voting_period" }],
      pages: [[chainProposal({ id: 5n, status: ProposalStatus.PROPOSAL_STATUS_PASSED, finalTallyResult: TALLY })]]
    });

    await job.run(new AbortController().signal);

    expect((await readProposals())[0]).toMatchObject({ votingEndTime: new Date(1_792_604_800_000), finalTallyYes: null });
  });

  it("leaves an ended proposal it already filled alone without querying the chain", async () => {
    const { job, rpc, logger } = await setup({
      stored: [
        {
          id: 1,
          status: "rejected",
          depositEndTime: new Date(1_793_000_000_000),
          votingStartTime: new Date(1_792_000_000_000),
          votingEndTime: new Date(1_792_604_800_000),
          finalTallyYes: "1",
          finalTallyAbstain: "0",
          finalTallyNo: "2",
          finalTallyNoWithVeto: "0"
        }
      ],
      pages: []
    });

    await job.run(new AbortController().signal);

    expect(rpc.getTipHeight).not.toHaveBeenCalled();
    expect(rpc.abciQuery).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith({ event: "GOV_PROPOSALS_COMPLETE" });
  });

  it("stops paging once the run is aborted", async () => {
    const { job, rpc } = await setup({ stored: [{ id: 1, status: "passed" }], pages: [[chainProposal({ id: 1n })]] });
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  async function setup(input: {
    stored: (Partial<typeof Proposals.$inferInsert> & Pick<typeof Proposals.$inferInsert, "id" | "status">)[];
    pages: Partial<Proposal>[][];
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.proposals`);
    await db.insert(Proposals).values(input.stored.map(proposal => ({ submitHeight: 100, ...proposal })));

    const rpc = mock<RpcClientPool>();
    rpc.getTipHeight.mockResolvedValue(TIP_HEIGHT);
    input.pages.forEach((proposals, index) => {
      const nextKey = index < input.pages.length - 1 ? new Uint8Array([index + 1]) : new Uint8Array();
      rpc.abciQuery.mockResolvedValueOnce({ value: encodePage(proposals, nextKey) });
    });
    const logger = mock<LoggerService>();
    const job = new GovProposalsJob(rpc, db, logger);

    return {
      job,
      rpc,
      logger,
      readProposals: () =>
        db
          .select({
            id: Proposals.id,
            depositEndTime: Proposals.depositEndTime,
            votingStartTime: Proposals.votingStartTime,
            votingEndTime: Proposals.votingEndTime,
            finalTallyYes: Proposals.finalTallyYes,
            finalTallyAbstain: Proposals.finalTallyAbstain,
            finalTallyNo: Proposals.finalTallyNo,
            finalTallyNoWithVeto: Proposals.finalTallyNoWithVeto
          })
          .from(Proposals)
          .orderBy(Proposals.id)
    };
  }
});

function chainProposal(input: Partial<Proposal> & { id: bigint }): Partial<Proposal> {
  return { status: ProposalStatus.PROPOSAL_STATUS_PASSED, depositEndTime: DEPOSIT_END, votingStartTime: VOTING_START, votingEndTime: VOTING_END, ...input };
}

function encodePage(proposals: Partial<Proposal>[], nextKey: Uint8Array): string {
  return toBase64(QueryProposalsResponse.encode(QueryProposalsResponse.fromPartial({ proposals, pagination: { nextKey, total: 0n } })).finish());
}
