import { brotliCompressSync, constants } from "node:zlib";
import { describe, expect, it } from "vitest";

import type { BlockEventLog } from "@src/db/schema";
import { decodeEventLog, encodeEventLog, EVENT_LOG_BROTLI_QUALITY } from "@src/events/event-log-codec";

describe("event log codec", () => {
  it("decodes what it encodes", () => {
    const log: BlockEventLog = {
      block: [{ type: "slash", index: 0, msgIndex: null, attributes: [["address", "akashvalcons1"]] }],
      transactions: [{ index: 2, events: [{ type: "transfer", index: 0, msgIndex: 0, attributes: [["amount", "5uakt"]] }] }]
    };

    expect(decodeEventLog(encodeEventLog(log))).toEqual(log);
  });

  it("decodes multi-byte characters in attribute values", () => {
    const log: BlockEventLog = { block: [{ type: "message", index: 0, msgIndex: null, attributes: [["memo", "déploiement ✓"]] }], transactions: [] };

    expect(decodeEventLog(encodeEventLog(log))).toEqual(log);
  });

  it("encodes the log's JSON as brotli at the configured quality", () => {
    const log = repetitiveLog();

    expect(encodeEventLog(log)).toEqual(brotliCompressSync(JSON.stringify(log), { params: { [constants.BROTLI_PARAM_QUALITY]: EVENT_LOG_BROTLI_QUALITY } }));
  });

  it("stores a repetitive event log in a fraction of its JSON size", () => {
    const log = repetitiveLog();

    expect(encodeEventLog(log).length).toBeLessThan(JSON.stringify(log).length / 4);
  });

  function repetitiveLog(): BlockEventLog {
    const transfer = {
      type: "transfer",
      index: 0,
      msgIndex: 0,
      attributes: [["recipient", "akash1nc5tatafv6eyq7llkr2gv50ff9e22mnf70qgjlv737ktmt4eswrqyagled"]] as [string, string][]
    };
    return { block: [], transactions: Array.from({ length: 20 }, (_, index) => ({ index, events: [transfer] })) };
  }
});
