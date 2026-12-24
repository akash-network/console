import { fromBase64, toHex } from "@cosmjs/encoding";
import { decodeTxRaw } from "@cosmjs/proto-signing";
import { asc, eq, min } from "drizzle-orm";
import { createHash } from "node:crypto";
import { inject, singleton } from "tsyringe";

import type { FeeCoin } from "@src/db/schema";
import { Blocks, Messages, MessageTypes, Transactions } from "@src/db/schema";
import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { CheckedValues, CheckOutcome, ExplorerCheck } from "@src/jobs/explorer-check/explorer-check";
import { diffValues } from "@src/jobs/explorer-check/explorer-check";
import { readAtCheckpoint } from "@src/jobs/explorer-check/read-at-checkpoint";
import { mapWithConcurrency } from "@src/lib/map-with-concurrency/map-with-concurrency";
import { SYNC_STREAM } from "@src/pipeline/block-committer.service";
import { parseGas } from "@src/pipeline/parse-gas";
import type { ChainDatabase, ChainTransaction } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcBlockResult, RpcBlockResultsResult } from "@src/rpc/rpc-types";

const SAMPLED_BLOCKS = 50;
/** About a week, well within what public nodes keep. */
const SAMPLED_WINDOW_BLOCKS = 100_000;
const QUERY_CONCURRENCY = 5;

/** Blocks of the last week picked at random, each with its transactions: what they are, what they cost and how they ended. */
@singleton()
export class BlocksCheck implements ExplorerCheck {
  readonly name = "blocks";
  readonly #db: ChainDatabase;
  readonly #chain: ChainStateReader;
  readonly #rpc: RpcClientPool;

  constructor(@inject(CHAIN_DB) db: ChainDatabase, @inject(ChainStateReader) chain: ChainStateReader, @inject(RpcClientPool) rpc: RpcClientPool) {
    this.#db = db;
    this.#chain = chain;
    this.#rpc = rpc;
  }

  async run(signal: AbortSignal): Promise<CheckOutcome> {
    const index = await readAtCheckpoint(this.#db, { stream: SYNC_STREAM }, (tx, height) => this.#readSample(tx, height));
    if (index.status === "skipped") return index;

    const differences = await mapWithConcurrency(index.rows, QUERY_CONCURRENCY, async ({ height, values }) =>
      diffValues(`block ${height}`, await this.#readChain(height, signal), values)
    );

    return { status: "compared", height: index.height, compared: index.rows.length, differences: differences.flat() };
  }

  async #readChain(height: number, signal: AbortSignal): Promise<CheckedValues> {
    const block = await this.#chain.retry(() => this.#rpc.getBlock(height), { what: "block", height, signal });
    const results = await this.#chain.retry(() => this.#rpc.getBlockResults(height), { what: "block_results", height, signal });
    return chainValues(block, results);
  }

  async #readSample(tx: ChainTransaction, checkpoint: number): Promise<Array<{ height: number; values: CheckedValues }>> {
    const [{ first }] = await tx.select({ first: min(Blocks.height) }).from(Blocks);
    const sample = [];
    for (const height of pickHeights(Math.max(first ?? checkpoint, checkpoint - SAMPLED_WINDOW_BLOCKS + 1), checkpoint)) {
      sample.push({ height, values: await this.#readIndex(tx, height) });
    }
    return sample;
  }

  async #readIndex(tx: ChainTransaction, height: number): Promise<CheckedValues> {
    const [block] = await tx.select().from(Blocks).where(eq(Blocks.height, height));
    if (!block) return new Map();

    const transactions = await tx.select().from(Transactions).where(eq(Transactions.height, height)).orderBy(asc(Transactions.index));
    const messages = await tx
      .select({ txIndex: Messages.txIndex, type: MessageTypes.type })
      .from(Messages)
      .innerJoin(MessageTypes, eq(MessageTypes.id, Messages.typeId))
      .where(eq(Messages.height, height))
      .orderBy(asc(Messages.txIndex), asc(Messages.index));

    return toValues({
      hash: toHex(block.hash),
      datetime: block.datetime,
      proposer: block.proposerAddress,
      transactions: transactions.map(({ index, hash, ...transaction }) => ({
        ...transaction,
        hash: toHex(hash),
        messageTypes: messages.filter(({ txIndex }) => txIndex === index).map(({ type }) => type)
      }))
    });
  }
}

function pickHeights(from: number, to: number): number[] {
  const heights = Array.from({ length: SAMPLED_BLOCKS }, () => from + Math.floor(Math.random() * (to - from + 1)));
  return [...new Set(heights)];
}

function chainValues({ block_id, block }: RpcBlockResult, { txs_results: results }: RpcBlockResultsResult): CheckedValues {
  return toValues({
    hash: block_id.hash,
    datetime: new Date(block.header.time),
    proposer: block.header.proposer_address,
    transactions: block.data.txs.map((encoded, index) => {
      const raw = fromBase64(encoded);
      const { authInfo, body } = decodeTxRaw(raw);
      const result = results?.[index];
      return {
        hash: createHash("sha256").update(raw).digest("hex"),
        code: result?.code ?? 0,
        gasUsed: parseGas(result?.gas_used),
        gasWanted: parseGas(result?.gas_wanted),
        fee: authInfo.fee?.amount ?? [],
        messageTypes: body.messages.map(({ typeUrl }) => typeUrl)
      };
    })
  });
}

interface CheckedBlock {
  hash: string;
  datetime: Date;
  proposer: string;
  transactions: Array<{ hash: string; code: number; gasUsed: number; gasWanted: number; fee: FeeCoin[]; messageTypes: string[] }>;
}

function toValues({ hash, datetime, proposer, transactions }: CheckedBlock): CheckedValues {
  return new Map([
    ["hash", hash.toUpperCase()],
    ["time", datetime.toISOString()],
    ["proposer", proposer],
    ...transactions.flatMap(
      ({ hash, code, gasUsed, gasWanted, fee, messageTypes }, position): Array<[string, string]> => [
        [`transaction ${position} hash`, hash.toUpperCase()],
        [`transaction ${position} result`, `code ${code}, ${gasUsed} of ${gasWanted} gas`],
        [`transaction ${position} fee`, fee.map(({ amount, denom }) => `${amount}${denom}`).join(",")],
        [`transaction ${position} messages`, messageTypes.join(",")]
      ]
    )
  ]);
}
