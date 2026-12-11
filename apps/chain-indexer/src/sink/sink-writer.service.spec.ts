import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { SinkTotalsSnapshots, SinkTransfers } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { SinkBlockChanges, SinkTotals, SinkTransferChange } from "@src/sink/sink-deriver";
import { SinkWriter } from "@src/sink/sink-writer.service";

type TransferRow = typeof SinkTransfers.$inferSelect;

const KEY = { height: 100, sequence: 1 };
const OWNER = "akash1owner";
const RECIPIENT = "CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v";
const ACCOUNT_IDS = new Map([[OWNER, 7]]);

describe(SinkWriter.name, () => {
  it("names its log context", () => {
    const { logger } = setup();

    expect(logger.setContext).toHaveBeenCalledWith("SINK_WRITER");
  });

  it("reads and writes nothing for blocks without sink changes", async () => {
    const { writer, tx, inserts, reads } = setup();

    await writer.write(tx, [blockChanges(100, {})], ACCOUNT_IDS);

    expect(inserts).toEqual([]);
    expect(reads).toEqual([]);
  });

  it("logs each malformed event", async () => {
    const { writer, tx, logger } = setup();

    await writer.write(tx, [blockChanges(100, { warnings: ["first", "second"] }), blockChanges(101, { warnings: ["third"] })], ACCOUNT_IDS);

    expect(logger.warn.mock.calls.map(([entry]) => entry)).toEqual([
      { event: "SINK_EVENT_MALFORMED", warning: "first" },
      { event: "SINK_EVENT_MALFORMED", warning: "second" },
      { event: "SINK_EVENT_MALFORMED", warning: "third" }
    ]);
  });

  describe("totals", () => {
    it("writes one conflict-ignoring row per block that has totals", async () => {
      const { writer, tx, inserts } = setup();

      await writer.write(
        tx,
        [blockChanges(100, { totals: totals({ pendingCount: 1 }) }), blockChanges(101, {}), blockChanges(102, { totals: totals({ mintedCount: 2 }) })],
        ACCOUNT_IDS
      );

      expect(inserts).toEqual([
        {
          table: SinkTotalsSnapshots,
          rows: [
            { height: 100, ...totals({ pendingCount: 1 }) },
            { height: 102, ...totals({ mintedCount: 2 }) }
          ],
          conflict: "doNothing"
        }
      ]);
    });
  });

  describe("transfers", () => {
    it("stores a created transfer as pending under its owner's account, carrying the block and ordinal of its creation", async () => {
      const { writer, tx, upsertedTransfers } = setup();

      await writer.write(tx, [blockChanges(100, { transferChanges: [created(3)] })], ACCOUNT_IDS);

      expect(upsertedTransfers()).toEqual([
        {
          height: 100,
          sequence: 1,
          ownerAccountId: 7,
          recipient: RECIPIENT,
          amount: "10000000",
          status: "pending",
          hasVoidOrder: false,
          statusHeight: 100,
          lastChangeHeight: 100,
          lastChangeOrdinal: 3
        }
      ]);
    });

    it("refuses a created transfer whose owner was not interned", async () => {
      const { writer, tx } = setup();

      await expect(writer.write(tx, [blockChanges(100, { transferChanges: [created(0)] })], new Map())).rejects.toThrow(
        "No interned account id for address akash1owner"
      );
    });

    it("folds the later events of the batch onto the transfer and writes it once", async () => {
      const { writer, tx, upsertedTransfers } = setup();

      await writer.write(
        tx,
        [
          blockChanges(100, { transferChanges: [created(0)] }),
          blockChanges(105, { transferChanges: [{ kind: "voidOrdered", key: KEY, ordinal: 2 }] }),
          blockChanges(109, { transferChanges: [{ kind: "voidConfirmed", key: KEY, ordinal: 1 }] })
        ],
        ACCOUNT_IDS
      );

      expect(upsertedTransfers()).toEqual([
        expect.objectContaining({ status: "refund_pending", hasVoidOrder: true, statusHeight: 109, lastChangeHeight: 109, lastChangeOrdinal: 1 })
      ]);
    });

    it("reads the batch's transfers by their heights and sequences and folds the events onto the stored rows", async () => {
      const other = { height: 90, sequence: 4 };
      const { writer, tx, reads, upsertedTransfers } = setup({
        stored: [transferRow({ status: "pending", lastChangeHeight: 100, lastChangeOrdinal: 0 }), transferRow({ ...other, status: "voided", hasVoidOrder: true })]
      });

      await writer.write(
        tx,
        [
          blockChanges(120, {
            transferChanges: [
              { kind: "mintConfirmed", key: KEY, ordinal: 0 },
              { kind: "resolved", key: other, resolution: "confirmVoid", ordinal: 1 }
            ]
          })
        ],
        ACCOUNT_IDS
      );

      expect(reads).toEqual([
        {
          table: SinkTransfers,
          where: {
            sql: '("akash"."sink_transfers"."height" in ($1, $2) and "akash"."sink_transfers"."sequence" in ($3, $4))',
            params: [100, 90, 1, 4]
          }
        }
      ]);
      expect(upsertedTransfers()).toEqual([
        expect.objectContaining({ ...KEY, status: "minted", statusHeight: 120, lastChangeHeight: 120, lastChangeOrdinal: 0 }),
        expect.objectContaining({ ...other, status: "refund_pending", hasVoidOrder: true, statusHeight: 120, lastChangeHeight: 120, lastChangeOrdinal: 1 })
      ]);
    });

    it("reads each height and sequence once however many events name them", async () => {
      const { writer, tx, reads } = setup({ stored: [transferRow({})] });

      await writer.write(
        tx,
        [
          blockChanges(120, {
            transferChanges: [
              { kind: "voidOrdered", key: KEY, ordinal: 0 },
              { kind: "mintConfirmed", key: KEY, ordinal: 1 }
            ]
          })
        ],
        ACCOUNT_IDS
      );

      expect(reads[0].where.params).toEqual([100, 1]);
    });

    it("keeps the status height when an event changes the void order but not the status", async () => {
      const { writer, tx, upsertedTransfers } = setup({ stored: [transferRow({ status: "minted", statusHeight: 104 })] });

      await writer.write(tx, [blockChanges(120, { transferChanges: [{ kind: "voidOrdered", key: KEY, ordinal: 0 }] })], ACCOUNT_IDS);

      expect(upsertedTransfers()).toEqual([
        expect.objectContaining({ status: "minted", hasVoidOrder: true, statusHeight: 104, lastChangeHeight: 120, lastChangeOrdinal: 0 })
      ]);
    });

    it.each([
      ["an earlier block", 110, 9],
      ["the same block at the same ordinal", 115, 4],
      ["the same block at an earlier ordinal", 115, 3]
    ])("skips an event from %s than the row's last change", async (_position, height, ordinal) => {
      const { writer, tx, inserts } = setup({ stored: [transferRow({ status: "minted", lastChangeHeight: 115, lastChangeOrdinal: 4 })] });

      await writer.write(tx, [blockChanges(height, { transferChanges: [{ kind: "refunded", key: KEY, ordinal }] })], ACCOUNT_IDS);

      expect(inserts).toEqual([]);
    });

    it.each([
      ["the same block at a later ordinal", 115, 5],
      ["a later block at an earlier ordinal", 116, 0]
    ])("applies an event from %s than the row's last change", async (_position, height, ordinal) => {
      const { writer, tx, upsertedTransfers } = setup({ stored: [transferRow({ status: "minted", lastChangeHeight: 115, lastChangeOrdinal: 4 })] });

      await writer.write(tx, [blockChanges(height, { transferChanges: [{ kind: "refunded", key: KEY, ordinal }] })], ACCOUNT_IDS);

      expect(upsertedTransfers()).toEqual([expect.objectContaining({ status: "refunded", statusHeight: height, lastChangeOrdinal: ordinal })]);
    });

    it("changes nothing when the block that created and settled a transfer is committed again", async () => {
      const { writer, tx, inserts } = setup({ stored: [transferRow({ status: "minted", statusHeight: 100, lastChangeHeight: 100, lastChangeOrdinal: 1 })] });

      await writer.write(tx, [blockChanges(100, { transferChanges: [created(0), { kind: "mintConfirmed", key: KEY, ordinal: 1 }] })], ACCOUNT_IDS);

      expect(inserts).toEqual([]);
    });

    it("warns about a status event for a transfer it never saw created and writes nothing", async () => {
      const { writer, tx, inserts, logger } = setup();

      await writer.write(tx, [blockChanges(120, { transferChanges: [{ kind: "mintConfirmed", key: KEY, ordinal: 0 }] })], ACCOUNT_IDS);

      expect(inserts).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith({ event: "SINK_TRANSFER_NOT_FOUND", height: 120, change: "mintConfirmed", transfer: KEY });
    });

    it("upserts the changed transfers on their chain id, replacing every other column", async () => {
      const { writer, tx, inserts } = setup();

      await writer.write(tx, [blockChanges(100, { transferChanges: [created(0)] })], ACCOUNT_IDS);

      expect(inserts).toEqual([
        {
          table: SinkTransfers,
          rows: [expect.objectContaining(KEY)],
          conflict: {
            target: [SinkTransfers.height, SinkTransfers.sequence],
            set: {
              ownerAccountId: "excluded.owner_account_id",
              recipient: "excluded.recipient",
              amount: "excluded.amount",
              status: "excluded.status",
              hasVoidOrder: "excluded.has_void_order",
              statusHeight: "excluded.status_height",
              lastChangeHeight: "excluded.last_change_height",
              lastChangeOrdinal: "excluded.last_change_ordinal"
            }
          }
        }
      ]);
    });
  });

  function created(ordinal: number): SinkTransferChange {
    return { kind: "created", key: KEY, owner: OWNER, recipient: RECIPIENT, amount: "10000000", ordinal };
  }

  function transferRow(overrides: Partial<TransferRow>): TransferRow {
    return {
      ...KEY,
      ownerAccountId: 7,
      recipient: RECIPIENT,
      amount: "10000000",
      status: "pending",
      hasVoidOrder: false,
      statusHeight: 100,
      lastChangeHeight: 100,
      lastChangeOrdinal: 0,
      ...overrides
    };
  }

  function totals(overrides: Partial<SinkTotals>): SinkTotals {
    return {
      pendingAmount: "0",
      pendingCount: 0,
      mintedAmount: "0",
      mintedCount: 0,
      voidedAmount: "0",
      voidedCount: 0,
      refundPendingAmount: "0",
      refundPendingCount: 0,
      refundedAmount: "0",
      refundedCount: 0,
      ...overrides
    };
  }

  function blockChanges(height: number, changes: Partial<Omit<SinkBlockChanges, "height">>): SinkBlockChanges {
    return { height, totals: null, transferChanges: [], warnings: [], ...changes };
  }

  function setup(input: { stored?: TransferRow[] } = {}) {
    const dialect = new PgDialect();
    const render = (fragment: SQL) => {
      const { sql, params } = dialect.sqlToQuery(fragment);
      return { sql, params };
    };
    const inserts: Array<{ table: unknown; rows: Record<string, unknown>[]; conflict: unknown }> = [];
    const reads: Array<{ table: unknown; where: { sql: string; params: unknown[] } }> = [];

    const tx = {
      select: () => ({
        from: (table: unknown) => ({
          where: async (where: SQL) => {
            reads.push({ table, where: render(where) });
            return input.stored ?? [];
          }
        })
      }),
      insert: (table: unknown) => ({
        values: (rows: Record<string, unknown>[]) => ({
          onConflictDoNothing: async () => {
            inserts.push({ table, rows, conflict: "doNothing" });
          },
          onConflictDoUpdate: async (config: { target: unknown; set: Record<string, SQL> }) => {
            const set = Object.fromEntries(Object.entries(config.set).map(([column, value]) => [column, render(value).sql]));
            inserts.push({ table, rows, conflict: { target: config.target, set } });
          }
        })
      })
    };

    const logger = mock<LoggerService>();
    const upsertedTransfers = () => inserts.filter(insert => insert.table === SinkTransfers).flatMap(insert => insert.rows);

    return { writer: new SinkWriter(logger), tx: tx as unknown as ChainTransaction, inserts, reads, upsertedTransfers, logger };
  }
});
