import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

import type { BlockEventLog } from "@src/db/schema";

/** Quality 5 compresses a block in tens of microseconds; the maximum is about 50 times slower for rows only 5% smaller. */
export const EVENT_LOG_BROTLI_QUALITY = 5;

export function encodeEventLog(log: BlockEventLog): Buffer {
  return brotliCompressSync(JSON.stringify(log), { params: { [constants.BROTLI_PARAM_QUALITY]: EVENT_LOG_BROTLI_QUALITY } });
}

export function decodeEventLog(encoded: Uint8Array): BlockEventLog {
  return JSON.parse(brotliDecompressSync(encoded).toString()) as BlockEventLog;
}
