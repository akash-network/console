import { inject, singleton } from "tsyringe";

import { BalancesCheck } from "@src/jobs/explorer-check/balances.check";
import { BlocksCheck } from "@src/jobs/explorer-check/blocks.check";
import type { CheckDifference, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { ProposalsCheck } from "@src/jobs/explorer-check/proposals.check";
import { StakeCheck } from "@src/jobs/explorer-check/stake.check";
import { TransfersCheck } from "@src/jobs/explorer-check/transfers.check";
import { ValidatorPowerCheck } from "@src/jobs/explorer-check/validator-power.check";
import { VotesCheck } from "@src/jobs/explorer-check/votes.check";
import { LoggerService } from "@src/providers/logging.provider";

const MAX_DIFFERENCES_LOGGED_PER_CHECK = 20;

/**
 * Compares a new sample of what the explorer shows with the chain at the same height on every run, and fails when
 * anything differs or could not be compared, so that wrong numbers reach the team before they reach a visitor.
 */
@singleton()
export class ExplorerCheckJob {
  readonly #checks: ExplorerCheck[];
  readonly #logger: LoggerService;

  constructor(
    @inject(BalancesCheck) balances: BalancesCheck,
    @inject(StakeCheck) stake: StakeCheck,
    @inject(ProposalsCheck) proposals: ProposalsCheck,
    @inject(VotesCheck) votes: VotesCheck,
    @inject(ValidatorPowerCheck) validatorPower: ValidatorPowerCheck,
    @inject(BlocksCheck) blocks: BlocksCheck,
    @inject(TransfersCheck) transfers: TransfersCheck,
    @inject(LoggerService) logger: LoggerService
  ) {
    this.#checks = [balances, stake, proposals, votes, validatorPower, blocks, transfers];
    this.#logger = logger;
    this.#logger.setContext("EXPLORER_CHECK");
  }

  async run(signal: AbortSignal): Promise<void> {
    const problems: string[] = [];

    for (const check of this.#checks) {
      signal.throwIfAborted();
      const problem = await this.#runCheck(check, signal);
      if (problem) problems.push(problem);
    }

    if (problems.length > 0) {
      throw new Error(`Explorer check failed: ${problems.join(", ")}`);
    }
  }

  /** Keeps one check that cannot finish from hiding what the others find. */
  async #runCheck(check: ExplorerCheck, signal: AbortSignal): Promise<string | null> {
    try {
      const outcome = await check.run(signal);
      if (outcome.status === "skipped") {
        this.#logger.warn({ event: "EXPLORER_CHECK_SKIPPED", check: check.name, reason: outcome.reason });
        return null;
      }

      const { height, compared, differences } = outcome;
      this.#logDifferences(check, height, differences);
      this.#logger.info({ event: "EXPLORER_CHECK_COMPARED", check: check.name, height, compared, differences: differences.length });
      return differences.length > 0 ? `${check.name} has ${differences.length} difference(s) at height ${height}` : null;
    } catch (error) {
      signal.throwIfAborted();
      this.#logger.error({ event: "EXPLORER_CHECK_NOT_FINISHED", check: check.name, error });
      return `${check.name} did not finish`;
    }
  }

  #logDifferences(check: ExplorerCheck, height: number, differences: CheckDifference[]): void {
    for (const difference of differences.slice(0, MAX_DIFFERENCES_LOGGED_PER_CHECK)) {
      this.#logger.error({ event: "EXPLORER_CHECK_DIFFERENCE", check: check.name, height, ...difference });
    }
  }
}
