import type { RpcClientPool, RpcRequestOptions } from "@src/rpc/rpc-client-pool.service";
import type { RpcBlockResult, RpcBlockResultsResult } from "@src/rpc/rpc-types";

export const CHUNK_SIZE = 1_000;

/** Block heights start at 1, so the first chunk holds 999 blocks; aligning it at 0 would leave it forever one block short of complete. */
const FIRST_BLOCK_HEIGHT = 1;

/** Padding width for heights in object keys; 10 digits keeps keys lexicographically sortable past height 9,999,999,999. */
const HEIGHT_PAD_WIDTH = 10;

/** One archived block: the verbatim raw RPC payloads of /block and /block_results plus the height they belong to. */
export interface RawBlockRecord {
  height: number;
  block: RpcBlockResult;
  block_results: RpcBlockResultsResult;
}

/** A raw block record and the name of the node whose /block it came from. */
export interface SourcedRawBlockRecord {
  record: RawBlockRecord;
  node: string;
}

/** Fetches the raw /block and /block_results payloads for a height in parallel and pairs them into one record. */
export async function fetchRawBlock(pool: RpcClientPool, height: number): Promise<RawBlockRecord> {
  const [block, blockResults] = await Promise.all([pool.getBlock(height), pool.getBlockResults(height)]);
  return { height, block, block_results: blockResults };
}

/** Like fetchRawBlock, also naming the node the /block came from, and both payloads honor the node exclusion. */
export async function fetchSourcedRawBlock(pool: RpcClientPool, height: number, options: RpcRequestOptions = {}): Promise<SourcedRawBlockRecord> {
  const [block, blockResults] = await Promise.all([pool.getSourcedBlock(height, options), pool.getBlockResults(height, options)]);
  return { record: { height, block: block.result, block_results: blockResults }, node: block.node };
}

export interface ChunkRange {
  start: number;
  end: number;
}

export function chunkRangeFor(height: number): ChunkRange {
  const alignedStart = Math.floor(height / CHUNK_SIZE) * CHUNK_SIZE;
  return { start: Math.max(alignedStart, FIRST_BLOCK_HEIGHT), end: alignedStart + CHUNK_SIZE - 1 };
}

export function chunkBlockCount(range: ChunkRange): number {
  return range.end - range.start + 1;
}

export function isRangeContained(range: ChunkRange, startHeight: number, endHeight: number): boolean {
  return range.start >= startHeight && range.end <= endHeight;
}

export function chunkKey(chainId: string, range: ChunkRange): string {
  return `${chainId}/chunks/${padHeight(range.start)}-${padHeight(range.end)}.ndjson.zst`;
}

export function heightsIn(range: ChunkRange): number[] {
  return Array.from({ length: chunkBlockCount(range) }, (_, offset) => range.start + offset);
}

export function stagedBlockPrefix(chainId: string): string {
  return `${chainId}/blocks/`;
}

export function stagedBlockKey(chainId: string, height: number): string {
  return `${stagedBlockPrefix(chainId)}${padHeight(height)}.json.zst`;
}

export function heightOfStagedBlockKey(chainId: string, key: string): number {
  return Number.parseInt(key.slice(stagedBlockPrefix(chainId).length), 10);
}

function padHeight(height: number): string {
  return String(height).padStart(HEIGHT_PAD_WIDTH, "0");
}
