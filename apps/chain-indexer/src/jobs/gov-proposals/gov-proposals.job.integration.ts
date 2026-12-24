import { fromHex, toBase64 } from "@cosmjs/encoding";
import type { Proposal } from "cosmjs-types/cosmos/gov/v1/gov";
import { ProposalStatus } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryProposalsRequest, QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Blocks, Proposals } from "@src/db/schema";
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

    expect(logger.info).toHaveBeenCalledWith({ event: "GOV_PROPOSALS_RECONCILED", height: TIP_HEIGHT, pending: 2, updated: 1, notInState: 1, added: 0 });
  });

  it("holds a final tally back until the index has the proposal ended too", async () => {
    const { job, readProposals } = await setup({
      stored: [{ id: 5, status: "voting_period" }],
      pages: [[chainProposal({ id: 5n, status: ProposalStatus.PROPOSAL_STATUS_PASSED, finalTallyResult: TALLY })]]
    });

    await job.run(new AbortController().signal);

    expect((await readProposals())[0]).toMatchObject({ votingEndTime: new Date(1_792_604_800_000), finalTallyYes: null });
  });

  it("leaves an ended proposal it already filled alone", async () => {
    const { job, logger } = await setup({
      stored: [
        {
          id: 1,
          status: "rejected",
          messages: [],
          expedited: false,
          depositEndTime: new Date(1_793_000_000_000),
          votingStartTime: new Date(1_792_000_000_000),
          votingEndTime: new Date(1_792_604_800_000),
          finalTallyYes: "1",
          finalTallyAbstain: "0",
          finalTallyNo: "2",
          finalTallyNoWithVeto: "0"
        }
      ],
      pages: [[chainProposal({ id: 1n, finalTallyResult: TALLY })]]
    });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ pending: 0, updated: 0, added: 0 }));
  });

  it("fills the content of a proposal stored without its messages", async () => {
    const { job, readContents } = await setup({
      stored: [{ id: 1, status: "passed" }],
      pages: [[chainProposal({ id: 1n, title: "Upload contract", messages: [{ typeUrl: "/cosmwasm.wasm.v1.MsgStoreCode", value: new Uint8Array([1]) }] })]]
    });

    await job.run(new AbortController().signal);

    expect(await readContents()).toEqual([
      { id: 1, status: "passed", title: "Upload contract", submitHeight: 100, messages: [{ typeUrl: "/cosmwasm.wasm.v1.MsgStoreCode", value: "AQ==" }] }
    ]);
  });

  it("adds only the proposals submitted before the chain's first block, once", async () => {
    const pages = [
      [
        chainProposal({ id: 1n, title: "Before the first block", submitTime: { seconds: 1_699_999_999n, nanos: 0 } }),
        chainProposal({ id: 2n, title: "In the first block", submitTime: { seconds: 1_700_000_000n, nanos: 0 } }),
        chainProposal({ id: 3n, title: "Without a submit time" })
      ]
    ];
    const { job, logger, readContents } = await setup({ stored: [], pages, firstBlockTime: new Date(1_700_000_000_000) });

    await job.run(new AbortController().signal);
    await job.run(new AbortController().signal);

    expect(await readContents()).toEqual([{ id: 1, status: "passed", title: "Before the first block", submitHeight: null, messages: [] }]);
    expect(logger.info.mock.calls.map(([entry]) => entry)).toEqual([expect.objectContaining({ added: 1 }), expect.objectContaining({ added: 0 })]);
  });

  it("adds no proposal while the first block is not indexed, since a backfill may still reach it", async () => {
    const { job, readContents } = await setup({
      stored: [],
      pages: [[chainProposal({ id: 1n, submitTime: { seconds: 1_600_000_000n, nanos: 0 } })]]
    });

    await job.run(new AbortController().signal);

    expect(await readContents()).toEqual([]);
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
    firstBlockTime?: Date;
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.proposals, cosmos.blocks CASCADE`);
    if (input.stored.length > 0) {
      await db.insert(Proposals).values(input.stored.map(proposal => ({ submitHeight: 100, ...proposal })));
    }
    if (input.firstBlockTime) {
      await db.insert(Blocks).values({ height: 1, datetime: input.firstBlockTime, hash: Buffer.from([1]), proposerAddress: "AA", txCount: 0 });
    }

    const rpc = mock<RpcClientPool>();
    rpc.getTipHeight.mockResolvedValue(TIP_HEIGHT);
    input.pages.forEach((proposals, index) => {
      const nextKey = index < input.pages.length - 1 ? new Uint8Array([index + 1]) : new Uint8Array();
      rpc.abciQuery.mockResolvedValueOnce({ value: encodePage(proposals, nextKey) });
    });
    rpc.abciQuery.mockResolvedValue({ value: encodePage(input.pages.at(-1) ?? [], new Uint8Array()) });
    const logger = mock<LoggerService>();
    const job = new GovProposalsJob(rpc, db, logger);

    return {
      job,
      rpc,
      logger,
      readContents: () =>
        db
          .select({ id: Proposals.id, status: Proposals.status, title: Proposals.title, submitHeight: Proposals.submitHeight, messages: Proposals.messages })
          .from(Proposals)
          .orderBy(Proposals.id),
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
