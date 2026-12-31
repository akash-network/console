import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";

import type { RawBlockRecord } from "@src/archive/archive-layout";

/** Level 3 is zstd's default: ~3-4x compression on block JSON at negligible CPU next to RPC latency. */
const ZSTD_LEVEL = 3;
const NEWLINE = "\n";

/** A chunk of airdrop-sized blocks holds more JSON than V8's longest string (about 512 MB), so records are joined as bytes. */
export function encodeRecords(records: RawBlockRecord[]): Buffer {
  const ndjson = Buffer.concat(records.map(record => Buffer.from(`${JSON.stringify(record)}${NEWLINE}`)));
  return zstdCompressSync(ndjson, { params: { [constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } });
}

/** Lines are cut out of the bytes one at a time for the same reason records are joined as bytes. */
export function decodeRecords(buffer: Buffer): RawBlockRecord[] {
  const ndjson = zstdDecompressSync(buffer);
  const records: RawBlockRecord[] = [];

  for (let lineStart = 0; lineStart < ndjson.length; ) {
    const newlineAt = ndjson.indexOf(NEWLINE, lineStart);
    const lineEnd = newlineAt === -1 ? ndjson.length : newlineAt;
    if (lineEnd > lineStart) {
      records.push(JSON.parse(ndjson.toString("utf8", lineStart, lineEnd)) as RawBlockRecord);
    }
    lineStart = lineEnd + 1;
  }

  return records;
}
