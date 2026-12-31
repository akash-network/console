import { asc, eq } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { FeeCoin } from "@src/db/schema";
import { Blocks, Proposals } from "@src/db/schema";
import { sumFeeCoins } from "@src/gov/coin-total";
import type { ChainProposal } from "@src/gov/gov-proposal-query";
import { decodeProposals, encodeProposalsRequest, PROPOSALS_PATH } from "@src/gov/gov-proposal-query";
import { ENDED_PROPOSAL_STATUSES } from "@src/gov/proposal-fill";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckedValues, CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

/** The final tally comes from the `gov-proposals` job, which runs after the block that ends the vote. */
const TALLY_GRACE_MS = 60 * 60 * 1_000;

interface StoredProposal extends Pick<typeof Proposals.$inferSelect, "id" | "status" | "totalDeposit"> {
  yes: string | null;
  abstain: string | null;
  no: string | null;
  noWithVeto: string | null;
}

/** Every proposal the chain still knows: how it stands, what was deposited and how the vote ended. */
@singleton()
export class ProposalsCheck implements ExplorerCheck {
  readonly name = "proposals";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ChainStateReader) chain: ChainStateReader) {
    this.#db = db;
    this.#chain = chain;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: SYNC_STREAM, module: "gov" }, (tx, height) => this.#readIndex(tx, height));
    if (index.status === "skipped") return index;

    const { height, rows } = index;
    const onChain = await this.#chain.readAll(PROPOSALS_PATH, encodeProposalsRequest, decodeProposals, { height, signal });
    const chainById = new Map(onChain.map(proposal => [proposal.id, proposal]));
    const indexById = new Map(rows.proposals.map(proposal => [proposal.id, proposal]));
    const ids = [...new Set([...chainById.keys(), ...indexById.keys()])].filter(id => chainById.has(id) || !isDroppedByChain(indexById.get(id)));

    const differences = ids.flatMap(id => {
      const chain = chainById.get(id);
      const stored = indexById.get(id);
      const hasFinalTally = !!chain?.votingEndTime && chain.votingEndTime.getTime() + TALLY_GRACE_MS < rows.reachedAt.getTime();
      return diffValues(`proposal ${id}`, chainValues(chain, hasFinalTally), indexValues(stored, hasFinalTally));
    });

    return { status: "compared", height, compared: ids.length, differences };
  }

  async #readIndex(tx: ChainTransaction, height: number): Promise<{ reachedAt: Date; proposals: StoredProposal[] }> {
    const [block] = await tx.select({ datetime: Blocks.datetime }).from(Blocks).where(eq(Blocks.height, height));
    const proposals = await tx
      .select({
        id: Proposals.id,
        status: Proposals.status,
        totalDeposit: Proposals.totalDeposit,
        yes: Proposals.finalTallyYes,
        abstain: Proposals.finalTallyAbstain,
        no: Proposals.finalTallyNo,
        noWithVeto: Proposals.finalTallyNoWithVeto
      })
      .from(Proposals)
      .orderBy(asc(Proposals.id));

    return { reachedAt: block.datetime, proposals };
  }
}

/** The chain forgets a proposal that never got its deposit, which the index keeps as failed. */
function isDroppedByChain(stored: StoredProposal | undefined): boolean {
  return stored?.status === "failed";
}

function chainValues(proposal: ChainProposal | undefined, hasFinalTally: boolean): CheckedValues {
  if (!proposal) return new Map();
  return new Map([
    ["status", proposal.status ?? "unknown"],
    ["deposit", depositText(proposal.totalDeposit)],
    ...(hasFinalTally && proposal.finalTally ? [["tally", tallyText(proposal.finalTally)] as const] : [])
  ]);
}

function indexValues(proposal: StoredProposal | undefined, hasFinalTally: boolean): CheckedValues {
  if (!proposal) return new Map();
  const { status, totalDeposit, ...tally } = proposal;
  return new Map([
    ["status", status],
    ["deposit", depositText(totalDeposit)],
    ...(hasFinalTally && ENDED_PROPOSAL_STATUSES.includes(status) && tally.yes !== null ? [["tally", tallyText(tally)] as const] : [])
  ]);
}

function depositText(coins: FeeCoin[] | null): string {
  return sumFeeCoins(coins ?? [])
    .map(({ amount, denom }) => `${amount}${denom}`)
    .join(",");
}

function tallyText({ yes, abstain, no, noWithVeto }: Record<"yes" | "abstain" | "no" | "noWithVeto", string | null>): string {
  return `yes ${yes}, abstain ${abstain}, no ${no}, no with veto ${noWithVeto}`;
}
