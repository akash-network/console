import { describe, expect, it } from "vitest";

import type { BlockEventLog } from "@src/db/schema";
import { decodeEventLog, encodeEventLog } from "@src/events/event-log-codec";

describe("event log codec", () => {
  it("decodes what it encodes", () => {
    const log: BlockEventLog = {
      block: [{ type: "slash", index: 0, msgIndex: null, attributes: [["address", "akashvalcons1"]] }],
      transactions: [{ index: 2, events: [{ type: "transfer", index: 0, msgIndex: 0, attributes: [["amount", "5uakt"]] }] }]
    };

    expect(decodeEventLog(encodeEventLog(log))).toEqual(log);
  });

  it("stores a repetitive event log in a fraction of its JSON size", () => {
    const transfer = {
      type: "transfer",
      index: 0,
      msgIndex: 0,
      attributes: [["recipient", "akash1nc5tatafv6eyq7llkr2gv50ff9e22mnf70qgjlv737ktmt4eswrqyagled"]] as [string, string][]
    };
    const log: BlockEventLog = { block: [], transactions: Array.from({ length: 20 }, (_, index) => ({ index, events: [transfer] })) };

    expect(encodeEventLog(log).length).toBeLessThan(JSON.stringify(log).length / 4);
  });
});
