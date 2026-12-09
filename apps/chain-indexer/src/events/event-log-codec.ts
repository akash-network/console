import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import type { BlockEventLog } from "@src/db/schema";

/** Quality 5 compresses a block in tens of microseconds; the maximum is about 50 times slower for rows only 5% smaller. */
const BROTLI_QUALITY = 5;

export function encodeEventLog(log: BlockEventLog): Buffer {
  const json = Buffer.from(JSON.stringify(log), "utf8");
  return brotliCompressSync(json, { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: json.length } });
}

export function decodeEventLog(encoded: Uint8Array): BlockEventLog {
  return JSON.parse(brotliDecompressSync(encoded).toString("utf8")) as BlockEventLog;
}
