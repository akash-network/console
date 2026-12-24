import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { BalancesCheck } from "@src/jobs/explorer-check/balances.check";
import type { BlocksCheck } from "@src/jobs/explorer-check/blocks.check";
import type { CheckOutcome } from "@src/jobs/explorer-check/explorer-check";
import { ExplorerCheckJob } from "@src/jobs/explorer-check/explorer-check.job";
import type { ProposalsCheck } from "@src/jobs/explorer-check/proposals.check";
import type { StakeCheck } from "@src/jobs/explorer-check/stake.check";
import type { TransfersCheck } from "@src/jobs/explorer-check/transfers.check";
import type { ValidatorPowerCheck } from "@src/jobs/explorer-check/validator-power.check";
import type { VotesCheck } from "@src/jobs/explorer-check/votes.check";
import type { LoggerService } from "@src/providers/logging.provider";

const MATCHING: CheckOutcome = { status: "compared", height: 77, compared: 10, differences: [] };

describe(ExplorerCheckJob.name, () => {
  it("passes and tells how much it compared when everything matches the chain", async () => {
    const { job, logger, signal } = setup({ balances: MATCHING, stake: { ...MATCHING, height: 70 } });

    await job.run(signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "EXPLORER_CHECK_COMPARED", check: "balances", height: 77, compared: 10, differences: 0 });
    expect(logger.info).toHaveBeenCalledWith({ event: "EXPLORER_CHECK_COMPARED", check: "stake", height: 70, compared: 10, differences: 0 });
    for (const check of ["proposals", "votes", "validator-power", "blocks", "transfers"]) {
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "EXPLORER_CHECK_COMPARED", check }));
    }
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("fails and logs both values when one differs, after running the other checks too", async () => {
    const { job, stake, logger, signal } = setup({ balances: differing(1) });

    await expect(job.run(signal)).rejects.toThrow("Explorer check failed: balances has 1 difference(s) at height 77");

    expect(logger.error).toHaveBeenCalledWith({
      event: "EXPLORER_CHECK_DIFFERENCE",
      check: "balances",
      height: 77,
      subject: "akash1account0",
      field: "uakt",
      chain: "5",
      index: "6"
    });
    expect(stake.run).toHaveBeenCalledTimes(1);
  });

  it("logs at most twenty differences of a check but counts them all", async () => {
    const { job, logger, signal } = setup({ balances: differing(30) });

    await expect(job.run(signal)).rejects.toThrow("balances has 30 difference(s)");

    expect(logger.error).toHaveBeenCalledTimes(20);
  });

  it("fails when a check could not finish, after running the others", async () => {
    const down = new Error("All RPC nodes failed");
    const { job, logger, signal } = setup({ balances: down, stake: differing(2) });

    await expect(job.run(signal)).rejects.toThrow("Explorer check failed: balances did not finish, stake has 2 difference(s) at height 77");

    expect(logger.error).toHaveBeenCalledWith({ event: "EXPLORER_CHECK_NOT_FINISHED", check: "balances", error: down });
  });

  it("passes over a check that has nothing to compare yet", async () => {
    const { job, logger, signal } = setup({ stake: { status: "skipped", reason: "no-checkpoint" } });

    await job.run(signal);

    expect(logger.warn).toHaveBeenCalledWith({ event: "EXPLORER_CHECK_SKIPPED", check: "stake", reason: "no-checkpoint" });
  });

  it("stops at the abort instead of blaming the check it interrupted", async () => {
    const controller = new AbortController();
    const { job, balances, stake, logger } = setup({});
    balances.run.mockImplementation(async () => {
      controller.abort(new Error("job timed out"));
      throw new Error("aborted");
    });

    await expect(job.run(controller.signal)).rejects.toThrow("job timed out");

    expect(logger.error).not.toHaveBeenCalled();
    expect(stake.run).not.toHaveBeenCalled();
  });

  it("starts no check once the run is aborted", async () => {
    const { job, balances } = setup({});

    await expect(job.run(AbortSignal.abort(new Error("job timed out")))).rejects.toThrow("job timed out");

    expect(balances.run).not.toHaveBeenCalled();
  });

  function differing(count: number): CheckOutcome {
    return {
      ...MATCHING,
      differences: Array.from({ length: count }, (_, index) => ({ subject: `akash1account${index}`, field: "uakt", chain: "5", index: "6" }))
    };
  }

  function setup(input: { balances?: CheckOutcome | Error; stake?: CheckOutcome | Error }) {
    const balances = mock<BalancesCheck>({ name: "balances" });
    const stake = mock<StakeCheck>({ name: "stake" });
    balances.run.mockImplementation(async () => resultOf(input.balances));
    stake.run.mockImplementation(async () => resultOf(input.stake));
    const proposals = mock<ProposalsCheck>({ name: "proposals", run: async () => MATCHING });
    const votes = mock<VotesCheck>({ name: "votes", run: async () => MATCHING });
    const validatorPower = mock<ValidatorPowerCheck>({ name: "validator-power", run: async () => MATCHING });
    const blocks = mock<BlocksCheck>({ name: "blocks", run: async () => MATCHING });
    const transfers = mock<TransfersCheck>({ name: "transfers", run: async () => MATCHING });
    const logger = mock<LoggerService>();
    return {
      job: new ExplorerCheckJob(balances, stake, proposals, votes, validatorPower, blocks, transfers, logger),
      balances,
      stake,
      logger,
      signal: new AbortController().signal
    };
  }

  function resultOf(outcome: CheckOutcome | Error = MATCHING): CheckOutcome {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }
});
