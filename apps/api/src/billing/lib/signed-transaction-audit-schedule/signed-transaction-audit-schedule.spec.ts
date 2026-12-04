import { describe, expect, it } from "vitest";

import { nextSignedTransactionAuditAt, SIGNED_TRANSACTION_AUDIT_INTERVAL_MS } from "./signed-transaction-audit-schedule";

describe(nextSignedTransactionAuditAt.name, () => {
  it.each([
    ["just after a mark", "2026-12-04T10:00:00.001Z", "2026-12-04T10:10:00.000Z"],
    ["midway between marks", "2026-12-04T10:04:30.000Z", "2026-12-04T10:10:00.000Z"],
    ["a moment before a mark", "2026-12-04T10:09:59.999Z", "2026-12-04T10:10:00.000Z"],
    ["across an hour", "2026-12-04T10:57:12.000Z", "2026-12-04T11:00:00.000Z"],
    ["across a day", "2026-12-04T23:55:00.000Z", "2026-12-05T00:00:00.000Z"]
  ])("names the next ten-minute mark %s", (_case, now, expected) => {
    expect(nextSignedTransactionAuditAt(new Date(now)).toISOString()).toBe(expected);
  });

  it("names the mark after the one the clock stands on, so a run never queues itself again", () => {
    expect(nextSignedTransactionAuditAt(new Date("2026-12-04T10:10:00.000Z")).toISOString()).toBe("2026-12-04T10:20:00.000Z");
  });

  it("runs every ten minutes", () => {
    expect(SIGNED_TRANSACTION_AUDIT_INTERVAL_MS).toBe(600_000);
  });
});
