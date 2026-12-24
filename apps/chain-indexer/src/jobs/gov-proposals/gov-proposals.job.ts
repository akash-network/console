import { eq, inArray, isNull, or, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, Proposals } from "@src/db/schema";
import type { ChainProposal } from "@src/gov/gov-proposal-query";
import { decodeProposals, encodeProposalsRequest, PROPOSALS_PATH } from "@src/gov/gov-proposal-query";
import type { StoredProposal } from "@src/gov/proposal-fill";
import { genesisProposalRow, proposalFill } from "@src/gov/proposal-fill";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const FIRST_BLOCK_HEIGHT = 1;

/**
 * Fills the deposit end, voting times and final tally of proposals from the chain's own copy, read at the tip, since
 * the blocks carry neither the gov params these times derive from nor the voting-power-weighted tally. Proposals still
 * open stay pending so a re-scheduled voting end is picked up; one the chain dropped from state is never filled. Proposals
 * older than the chain's first block came with its genesis, so no block holds them and they are added from the chain too.
 */
@singleton()
export class GovProposalsJob {
  readonly #rpc: RpcClientPool;
  readonly #db: ChainDatabase;
  readonly #logger: LoggerService;

  constructor(@inject(RpcClientPool) rpc: RpcClientPool, @inject(CHAIN_DB) db: ChainDatabase, @inject(LoggerService) logger: LoggerService) {
    this.#rpc = rpc;
    this.#db = db;
    this.#logger = logger;
    this.#logger.setContext("GOV_PROPOSALS");
  }

  async run(signal: AbortSignal): Promise<void> {
    const pending = await this.#findPending();
    const height = await this.#rpc.getTipHeight();
    const chainProposals = await this.#fetchProposals(height, signal);

    let updated = 0;
    let notInState = 0;
    for (const stored of pending) {
      const chainProposal = chainProposals.get(stored.id);
      if (!chainProposal) {
        notInState++;
        continue;
      }
      const fill = proposalFill(stored, chainProposal);
      if (fill) {
        await this.#db.update(Proposals).set(fill).where(eq(Proposals.id, stored.id));
        updated++;
      }
    }

    const added = await this.#addGenesisProposals([...chainProposals.values()]);

    this.#logger.info({ event: "GOV_PROPOSALS_RECONCILED", height, pending: pending.length, updated, notInState, added });
  }

  /** Waits for the first block to be indexed, since until then an older proposal may just not have been reached by a backfill. */
  async #addGenesisProposals(chainProposals: ChainProposal[]): Promise<number> {
    const [firstBlock] = await this.#db.select({ datetime: Blocks.datetime }).from(Blocks).where(eq(Blocks.height, FIRST_BLOCK_HEIGHT));
    if (!firstBlock) return 0;

    const rows = chainProposals
      .filter(({ submitTime }) => submitTime !== null && submitTime < firstBlock.datetime)
      .map(genesisProposalRow)
      .filter(row => row !== null);
    if (rows.length === 0) return 0;

    const added = await this.#db.insert(Proposals).values(rows).onConflictDoNothing().returning({ id: Proposals.id });
    return added.length;
  }

  async #findPending(): Promise<StoredProposal[]> {
    return this.#db
      .select({
        id: Proposals.id,
        status: Proposals.status,
        expedited: Proposals.expedited,
        failedReason: Proposals.failedReason,
        depositEndTime: Proposals.depositEndTime,
        votingStartTime: Proposals.votingStartTime,
        votingEndTime: Proposals.votingEndTime,
        finalTallyYes: Proposals.finalTallyYes,
        finalTallyAbstain: Proposals.finalTallyAbstain,
        finalTallyNo: Proposals.finalTallyNo,
        finalTallyNoWithVeto: Proposals.finalTallyNoWithVeto,
        hasMessages: sql<boolean>`${Proposals.messages} IS NOT NULL`
      })
      .from(Proposals)
      .where(
        or(
          inArray(Proposals.status, ["deposit_period", "voting_period"]),
          isNull(Proposals.depositEndTime),
          isNull(Proposals.votingStartTime),
          isNull(Proposals.votingEndTime),
          isNull(Proposals.finalTallyYes),
          isNull(Proposals.messages),
          isNull(Proposals.expedited)
        )
      )
      .orderBy(Proposals.id);
  }

  /** Every page is read at one height so a proposal moving between pages mid-run is neither skipped nor read twice. */
  async #fetchProposals(height: number, signal: AbortSignal): Promise<Map<number, ChainProposal>> {
    const proposals = new Map<number, ChainProposal>();
    let pageKey: Uint8Array | null = new Uint8Array();

    while (pageKey) {
      signal.throwIfAborted();
      const page = decodeProposals((await this.#rpc.abciQuery(PROPOSALS_PATH, encodeProposalsRequest(pageKey), height)).value);
      page.items.forEach(proposal => proposals.set(proposal.id, proposal));
      pageKey = page.nextKey;
    }

    return proposals;
  }
}
