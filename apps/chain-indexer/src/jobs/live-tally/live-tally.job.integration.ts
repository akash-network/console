import { fromHex, toBase64 } from "@cosmjs/encoding";
import type { TallyResult } from "cosmjs-types/cosmos/gov/v1/gov";
import { QueryTallyResultRequest, QueryTallyResultResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Proposals } from "@src/db/schema";
import { LiveTallyJob } from "@src/jobs/live-tally/live-tally.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const TIP_HEIGHT = 30_000_000;
const TALLY = { yesCount: "900", abstainCount: "50", noCount: "40", noWithVetoCount: "10" };

describe(LiveTallyJob.name, () => {
  it("stores the chain's running tally of each proposal in voting and of no other", async () => {
    const { job, rpc, logger, readTallies } = await setup({ tallies: { 2: TALLY, 3: { ...TALLY, yesCount: "1" } } });

    await job.run(new AbortController().signal);

    const time = expect.stringMatching(/^\d{4}-.*Z$/);
    expect(await readTallies()).toEqual([
      { id: 1, liveTally: null },
      { id: 2, liveTally: { yes: "900", abstain: "50", no: "40", noWithVeto: "10", height: TIP_HEIGHT, time } },
      { id: 3, liveTally: { yes: "1", abstain: "50", no: "40", noWithVeto: "10", height: TIP_HEIGHT, time } }
    ]);
    expect(rpc.abciQuery.mock.calls.map(([path, , height]) => [path, height])).toEqual(Array(2).fill(["/cosmos.gov.v1.Query/TallyResult", TIP_HEIGHT]));
    expect(logger.info).toHaveBeenCalledWith({ event: "LIVE_TALLIES_UPDATED", height: TIP_HEIGHT, proposals: 2 });
  });

  it("keeps the last tally when the chain answers with none", async () => {
    const { job, readTallies } = await setup({ tallies: { 3: TALLY } });

    await job.run(new AbortController().signal);

    expect((await readTallies()).map(({ liveTally }) => liveTally?.yes ?? null)).toEqual([null, null, "900"]);
  });

  it("asks the chain nothing while no proposal is in voting", async () => {
    const { job, rpc, db } = await setup({ tallies: {} });
    await db.update(Proposals).set({ status: "rejected" });

    await job.run(new AbortController().signal);

    expect(rpc.getTipHeight).not.toHaveBeenCalled();
  });

  it("stops once the run is aborted", async () => {
    const { job, rpc } = await setup({ tallies: { 2: TALLY } });
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  async function setup(input: { tallies: Record<number, TallyResult> }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Proposals);
    await db.insert(Proposals).values([
      { id: 1, status: "passed" },
      { id: 2, status: "voting_period" },
      { id: 3, status: "voting_period" }
    ]);

    const rpc = mock<RpcClientPool>();
    rpc.getTipHeight.mockResolvedValue(TIP_HEIGHT);
    rpc.abciQuery.mockImplementation(async (_path, request) => {
      const { proposalId } = QueryTallyResultRequest.decode(fromHex(request));
      const response = QueryTallyResultResponse.fromPartial({ tally: input.tallies[Number(proposalId)] });
      return { value: toBase64(QueryTallyResultResponse.encode(response).finish()) };
    });
    const logger = mock<LoggerService>();

    return {
      job: new LiveTallyJob(rpc, db, logger),
      rpc,
      db,
      logger,
      readTallies: () => db.select({ id: Proposals.id, liveTally: Proposals.liveTally }).from(Proposals).orderBy(Proposals.id)
    };
  }
});
