import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DecodedBlock, DecodedEvent, DecodedTransaction } from "@src/pipeline/decoded-block";
import type { SinkBlockChanges, SinkTotals } from "@src/sink/sink-deriver";
import { collectSinkAddresses, deriveSinkChanges, SINK_EVENT_TYPES } from "@src/sink/sink-deriver";

const KEY = { height: 29448411, sequence: 1 };
const OWNER = "akash1z6ql8ryp2sjdw2wgvrrwc0sm5u2yn4ghqxj4rl";
const RECIPIENT = "CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v";
const HEIGHT = 500;

describe(deriveSinkChanges.name, () => {
  it("derives nothing from a block without sink events", () => {
    const block = buildBlock({ txs: [{ events: [{ type: "transfer", attributes: { recipient: OWNER, amount: "5uakt" } }] }] });

    expect(deriveSinkChanges(block)).toEqual({ height: HEIGHT, totals: null, transferChanges: [], warnings: [] });
  });

  describe("transfers", () => {
    it("reads a created transfer with its owner, recipient and amount", () => {
      const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [createdEvent()] }] }));

      expect(changes.transferChanges).toEqual([{ kind: "created", key: KEY, owner: OWNER, recipient: RECIPIENT, amount: "10000000", ordinal: 0 }]);
      expect(changes.warnings).toEqual([]);
    });

    it("reads each status event under the transfer's creation height and sequence", () => {
      const events = [
        sinkEvent("EventVoidOrdered"),
        sinkEvent("EventMintConfirmed"),
        sinkEvent("EventVoidConfirmed", { challenge_end: '"2026-11-13T00:00:00Z"' }),
        sinkEvent("EventTransferRefunded", { sender: JSON.stringify(OWNER) })
      ];

      expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([
        { kind: "voidOrdered", key: KEY, ordinal: 0 },
        { kind: "mintConfirmed", key: KEY, ordinal: 1 },
        { kind: "voidConfirmed", key: KEY, ordinal: 2 },
        { kind: "refunded", key: KEY, ordinal: 3 }
      ]);
    });

    it.each([
      ["DECISION_RESTART", "restart"],
      ["DECISION_CONFIRM_MINT", "confirmMint"],
      ["DECISION_CONFIRM_VOID", "confirmVoid"]
    ])("reads a %s resolution", (decision, resolution) => {
      const events = [sinkEvent("EventTransferResolved", { decision: JSON.stringify(decision) })];

      expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([{ kind: "resolved", key: KEY, resolution, ordinal: 0 }]);
    });

    it("ignores events that do not describe a transfer and leaves them out of the ordinals", () => {
      const events = [sinkEvent("EventVoidVetoed"), { type: "coin_spent", attributes: {} }, sinkEvent("EventMintConfirmed")];

      expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([{ kind: "mintConfirmed", key: KEY, ordinal: 0 }]);
    });

    it("skips the events of a failed transaction", () => {
      const block = buildBlock({ txs: [{ code: 5, events: [createdEvent(), totalsEvent({ pending_count: '"9"' })] }] });

      expect(deriveSinkChanges(block)).toEqual({ height: HEIGHT, totals: null, transferChanges: [], warnings: [] });
    });

    it("numbers the transactions' events in order and the block-level events after them", () => {
      const other = { height: 29448412, sequence: 4 };
      const block = buildBlock({
        txs: [{ events: [createdEvent()] }, { events: [sinkEvent("EventVoidOrdered"), sinkEvent("EventMintConfirmed", {}, other)] }],
        blockEvents: [sinkEvent("EventTransferRefunded")]
      });

      expect(deriveSinkChanges(block).transferChanges.map(change => [change.kind, change.key, change.ordinal])).toEqual([
        ["created", KEY, 0],
        ["voidOrdered", KEY, 1],
        ["mintConfirmed", other, 2],
        ["refunded", KEY, 3]
      ]);
    });

    describe("when a reporter reports an outcome", () => {
      it("reads a report on its own as a report without settlement", () => {
        const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [sinkEvent("EventOutcomeReported")] }] }));

        expect(changes.transferChanges).toEqual([{ kind: "reportedWithoutSettlement", key: KEY, ordinal: 0 }]);
      });

      it.each([
        ["EventMintConfirmed", [{ kind: "mintConfirmed", key: KEY, ordinal: 0 }]],
        ["EventVoidConfirmed", [{ kind: "voidConfirmed", key: KEY, ordinal: 0 }]],
        ["EventReportConflict", []]
      ])("reads nothing more for a report that follows %s of the same transfer", (settlementEvent, expectedChanges) => {
        const events = [sinkEvent(settlementEvent), totalsEvent(), sinkEvent("EventOutcomeReported")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual(expectedChanges);
      });

      it.each([
        ["a different sequence", { height: KEY.height, sequence: 2 }],
        ["a different height", { height: 29448412, sequence: KEY.sequence }]
      ])("reads a report without settlement when the confirmation belongs to a transfer with %s", (_difference, otherKey) => {
        const events = [sinkEvent("EventMintConfirmed", {}, otherKey), sinkEvent("EventOutcomeReported")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([
          { kind: "mintConfirmed", key: otherKey, ordinal: 0 },
          { kind: "reportedWithoutSettlement", key: KEY, ordinal: 1 }
        ]);
      });

      it("pairs a confirmation with the first report that follows it only", () => {
        const events = [sinkEvent("EventMintConfirmed"), sinkEvent("EventOutcomeReported"), sinkEvent("EventOutcomeReported")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([
          { kind: "mintConfirmed", key: KEY, ordinal: 0 },
          { kind: "reportedWithoutSettlement", key: KEY, ordinal: 2 }
        ]);
      });

      it("does not pair a report with a void order or a creation of the same transfer", () => {
        const events = [createdEvent(), sinkEvent("EventVoidOrdered"), sinkEvent("EventOutcomeReported")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges.map(change => change.kind)).toEqual([
          "created",
          "voidOrdered",
          "reportedWithoutSettlement"
        ]);
      });

      it("does not pair a report with a confirmation of an earlier transaction", () => {
        const block = buildBlock({ txs: [{ events: [sinkEvent("EventMintConfirmed")] }, { events: [sinkEvent("EventOutcomeReported")] }] });

        expect(deriveSinkChanges(block).transferChanges.map(change => change.kind)).toEqual(["mintConfirmed", "reportedWithoutSettlement"]);
      });

      it("does not pair a block-level report with a confirmation of a transaction", () => {
        const block = buildBlock({ txs: [{ events: [sinkEvent("EventMintConfirmed")] }], blockEvents: [sinkEvent("EventOutcomeReported")] });

        expect(deriveSinkChanges(block).transferChanges.map(change => change.kind)).toEqual(["mintConfirmed", "reportedWithoutSettlement"]);
      });
    });

    describe("when an event is malformed", () => {
      it.each([
        ["has no id", {}],
        ["has an id that is not JSON", { id: "{" }],
        ["has an id that is not an object", { id: '"29448411"' }],
        ["has a null id", { id: "null" }],
        ["has an id without a height", { id: JSON.stringify({ owner: OWNER, sequence: "1" }) }],
        ["has an id without a sequence", { id: JSON.stringify({ owner: OWNER, height: "29448411" }) }],
        ["has a numeric height", { id: JSON.stringify({ owner: OWNER, height: 29448411, sequence: "1" }) }],
        ["has a negative sequence", { id: JSON.stringify({ owner: OWNER, height: "29448411", sequence: "-1" }) }],
        ["has a height above the integer range", { id: JSON.stringify({ owner: OWNER, height: "2147483648", sequence: "1" }) }]
      ])("warns about a status event that %s and reads no change", (_reason, attributes) => {
        const block = buildBlock({ txs: [{ events: [{ type: "akash.sink.v1.EventMintConfirmed", attributes }] }] });

        expect(deriveSinkChanges(block)).toEqual({
          height: HEIGHT,
          totals: null,
          transferChanges: [],
          warnings: [`height=${HEIGHT} ordinal=0 type=akash.sink.v1.EventMintConfirmed: malformed transfer event`]
        });
      });

      it("accepts the largest height and sequence the integer range holds", () => {
        const key = { height: 2147483647, sequence: 2147483647 };

        expect(deriveSinkChanges(buildBlock({ txs: [{ events: [sinkEvent("EventMintConfirmed", {}, key)] }] })).transferChanges).toEqual([
          { kind: "mintConfirmed", key, ordinal: 0 }
        ]);
      });

      it.each(["EventReportConflict", "EventOutcomeReported"])("warns about %s without a readable id", eventName => {
        const block = buildBlock({ txs: [{ events: [{ type: `akash.sink.v1.${eventName}`, attributes: {} }] }] });

        expect(deriveSinkChanges(block).warnings).toEqual([`height=${HEIGHT} ordinal=0 type=akash.sink.v1.${eventName}: malformed transfer event`]);
      });

      it("keeps a confirmation paired with its report across a malformed event between them", () => {
        const events = [sinkEvent("EventMintConfirmed"), { type: "akash.sink.v1.EventOutcomeReported", attributes: {} }, sinkEvent("EventOutcomeReported")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([{ kind: "mintConfirmed", key: KEY, ordinal: 0 }]);
      });

      it.each([
        ["no owner", { id: JSON.stringify({ height: "29448411", sequence: "1" }) }],
        ["an empty owner", { id: JSON.stringify({ owner: "", height: "29448411", sequence: "1" }) }],
        ["an owner that is not a string", { id: JSON.stringify({ owner: 7, height: "29448411", sequence: "1" }) }],
        ["no recipient", { recipient: "" }],
        ["an empty recipient", { recipient: '""' }],
        ["a recipient that is not a string", { recipient: "7" }],
        ["no amount", { amount: "" }],
        ["an amount that is not an object", { amount: '"10000000"' }],
        ["an amount that is not a number", { amount: JSON.stringify({ denom: "uakt", amount: "ten" }) }],
        ["a numeric amount", { amount: JSON.stringify({ denom: "uakt", amount: 10000000 }) }],
        ["an amount longer than the amount column", { amount: JSON.stringify({ denom: "uakt", amount: "1".repeat(39) }) }]
      ])("warns about a created transfer with %s", (_reason, overrides) => {
        const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [createdEvent(overrides)] }] }));

        expect(changes.transferChanges).toEqual([]);
        expect(changes.warnings).toEqual([`height=${HEIGHT} ordinal=0 type=akash.sink.v1.EventTransferCreated: malformed transfer event`]);
      });

      it("accepts an amount as long as the amount column", () => {
        const amount = "9".repeat(38);
        const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [createdEvent({ amount: JSON.stringify({ denom: "uakt", amount }) })] }] }));

        expect(changes.transferChanges).toEqual([{ kind: "created", key: KEY, owner: OWNER, recipient: RECIPIENT, amount, ordinal: 0 }]);
      });

      it.each([
        ["no decision", {}],
        ["an unknown decision", { decision: '"DECISION_INVALID"' }],
        ["a numeric decision", { decision: "1" }],
        ["a decision named after an object property", { decision: '"constructor"' }]
      ])("warns about a resolution with %s", (_reason, attributes) => {
        const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [sinkEvent("EventTransferResolved", attributes)] }] }));

        expect(changes.transferChanges).toEqual([]);
        expect(changes.warnings).toEqual([`height=${HEIGHT} ordinal=0 type=akash.sink.v1.EventTransferResolved: malformed transfer event`]);
      });

      it("keeps reading the events that follow a malformed one, counting it in the ordinals", () => {
        const events = [{ type: "akash.sink.v1.EventMintConfirmed", attributes: {} }, sinkEvent("EventTransferRefunded")];

        expect(deriveSinkChanges(buildBlock({ txs: [{ events }] })).transferChanges).toEqual([{ kind: "refunded", key: KEY, ordinal: 1 }]);
      });
    });
  });

  describe("totals", () => {
    it("reads the totals of a transaction's event", () => {
      const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [totalsEvent({ pending_amount: coin("10000000"), pending_count: '"1"' })] }] }));

      expect(changes.totals).toEqual(totals({ pendingAmount: "10000000", pendingCount: 1 }));
    });

    it("reads every amount and count from its own attribute", () => {
      const event = totalsEvent({
        pending_amount: coin("1"),
        pending_count: '"2"',
        minted_amount: coin("3"),
        minted_count: '"4"',
        voided_amount: coin("5"),
        voided_count: '"6"',
        refund_pending_amount: coin("7"),
        refund_pending_count: '"8"',
        refunded_amount: coin("9"),
        refunded_count: '"10"'
      });

      expect(deriveSinkChanges(buildBlock({ txs: [{ events: [event] }] })).totals).toEqual({
        pendingAmount: "1",
        pendingCount: 2,
        mintedAmount: "3",
        mintedCount: 4,
        voidedAmount: "5",
        voidedCount: 6,
        refundPendingAmount: "7",
        refundPendingCount: 8,
        refundedAmount: "9",
        refundedCount: 10
      });
    });

    it("keeps the last totals event of the last transaction that has one", () => {
      const block = buildBlock({
        txs: [
          { events: [totalsEvent({ minted_count: '"1"' }), totalsEvent({ minted_count: '"2"' })] },
          { events: [totalsEvent({ minted_count: '"3"' }), sinkEvent("EventMintConfirmed"), totalsEvent({ minted_count: '"4"' })] },
          { events: [sinkEvent("EventOutcomeReported")] }
        ]
      });

      expect(deriveSinkChanges(block).totals).toEqual(totals({ mintedCount: 4 }));
    });

    it("lets the end-block totals replace the transactions' totals", () => {
      const block = buildBlock({
        txs: [{ events: [totalsEvent({ minted_count: '"1"' })] }],
        blockEvents: [totalsEvent({ minted_count: '"7"', mode: "EndBlock" }), totalsEvent({ minted_count: '"8"', mode: "EndBlock" })]
      });

      expect(deriveSinkChanges(block).totals).toEqual(totals({ mintedCount: 8 }));
    });

    it("uses the begin-block totals only when no transaction reported totals", () => {
      const beginBlock = [totalsEvent({ minted_count: '"5"', mode: "BeginBlock" }), totalsEvent({ minted_count: '"6"', mode: "BeginBlock" })];

      expect(deriveSinkChanges(buildBlock({ blockEvents: beginBlock })).totals).toEqual(totals({ mintedCount: 6 }));
      expect(deriveSinkChanges(buildBlock({ txs: [{ events: [totalsEvent({ minted_count: '"1"' })] }], blockEvents: beginBlock })).totals).toEqual(
        totals({ mintedCount: 1 })
      );
    });

    it("reads the block-level totals from the totals events only", () => {
      const block = buildBlock({
        blockEvents: [totalsEvent({ minted_count: '"7"', mode: "EndBlock" }), sinkEvent("EventTransferRefunded", { mode: "EndBlock" })]
      });
      const beforeTransactions = buildBlock({ blockEvents: [totalsEvent({ minted_count: '"5"' }), sinkEvent("EventTransferRefunded")] });

      expect(deriveSinkChanges(block)).toEqual(expect.objectContaining({ totals: totals({ mintedCount: 7 }), warnings: [] }));
      expect(deriveSinkChanges(beforeTransactions)).toEqual(expect.objectContaining({ totals: totals({ mintedCount: 5 }), warnings: [] }));
    });

    it("prefers the end-block totals over the begin-block ones whatever their order", () => {
      const block = buildBlock({
        blockEvents: [totalsEvent({ minted_count: '"7"', mode: "EndBlock" }), totalsEvent({ minted_count: '"5"', mode: "BeginBlock" })]
      });

      expect(deriveSinkChanges(block).totals).toEqual(totals({ mintedCount: 7 }));
    });

    it("treats a block-level totals event without a mode as emitted before the transactions", () => {
      const block = buildBlock({ txs: [{ events: [totalsEvent({ minted_count: '"1"' })] }], blockEvents: [totalsEvent({ minted_count: '"5"' })] });

      expect(deriveSinkChanges(block).totals).toEqual(totals({ mintedCount: 1 }));
    });

    it("keeps an earlier transaction's totals and warns when a later transaction's totals are malformed", () => {
      const block = buildBlock({ txs: [{ events: [totalsEvent({ minted_count: '"1"' })] }, { events: [totalsEvent({ minted_count: "one" })] }] });

      expect(deriveSinkChanges(block)).toEqual({
        height: HEIGHT,
        totals: totals({ mintedCount: 1 }),
        transferChanges: [],
        warnings: [`height=${HEIGHT} type=akash.sink.v1.EventTotalsUpdated: malformed totals`]
      });
    });

    it("keeps the transactions' totals and ignores the begin-block ones when the end-block totals are malformed", () => {
      const block = buildBlock({
        txs: [{ events: [totalsEvent({ minted_count: '"1"' })] }],
        blockEvents: [totalsEvent({ minted_count: '"5"', mode: "BeginBlock" }), totalsEvent({ minted_count: "", mode: "EndBlock" })]
      });
      const withoutTransactions = buildBlock({
        blockEvents: [totalsEvent({ minted_count: '"5"', mode: "BeginBlock" }), totalsEvent({ minted_count: "", mode: "EndBlock" })]
      });

      expect(deriveSinkChanges(block).totals).toEqual(totals({ mintedCount: 1 }));
      expect(deriveSinkChanges(withoutTransactions).totals).toBeNull();
      expect(deriveSinkChanges(withoutTransactions).warnings).toHaveLength(1);
    });

    it.each([
      ["a missing amount", { voided_amount: "" }],
      ["an amount that is not a coin", { voided_amount: '"5"' }],
      ["an amount that is not a number", { voided_amount: coin("five") }],
      ["an amount longer than the amount column", { voided_amount: coin("1".repeat(39)) }],
      ["a missing count", { refunded_count: "" }],
      ["a count that is not JSON", { refunded_count: "{" }],
      ["an unquoted count", { refunded_count: "3" }],
      ["a negative count", { refunded_count: '"-1"' }],
      ["a count above the integer range", { refunded_count: '"2147483648"' }]
    ])("reads no totals from an event with %s", (_reason, overrides) => {
      const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [totalsEvent(overrides)] }] }));

      expect(changes.totals).toBeNull();
      expect(changes.warnings).toEqual([`height=${HEIGHT} type=akash.sink.v1.EventTotalsUpdated: malformed totals`]);
    });

    it("accepts the largest count the integer range holds", () => {
      const changes = deriveSinkChanges(buildBlock({ txs: [{ events: [totalsEvent({ refunded_count: '"2147483647"' })] }] }));

      expect(changes.totals).toEqual(totals({ refundedCount: 2147483647 }));
    });
  });

  it("lists every sink event type it reads for the decoder", () => {
    expect([...SINK_EVENT_TYPES].sort()).toEqual(
      [
        "EventMintConfirmed",
        "EventOutcomeReported",
        "EventReportConflict",
        "EventTotalsUpdated",
        "EventTransferCreated",
        "EventTransferRefunded",
        "EventTransferResolved",
        "EventVoidConfirmed",
        "EventVoidOrdered"
      ].map(name => `akash.sink.v1.${name}`)
    );
  });

  function createdEvent(overrides: Record<string, string> = {}): DecodedEvent {
    return sinkEvent("EventTransferCreated", {
      sender: JSON.stringify(OWNER),
      recipient: JSON.stringify(RECIPIENT),
      amount: coin("10000000"),
      height: '"29448411"',
      ...overrides
    });
  }

  function sinkEvent(eventName: string, attributes: Record<string, string> = {}, key = KEY): DecodedEvent {
    const id = JSON.stringify({ owner: OWNER, height: String(key.height), sequence: String(key.sequence) });
    return { type: `akash.sink.v1.${eventName}`, attributes: { id, msg_index: "0", ...attributes } };
  }

  function totalsEvent(overrides: Record<string, string> = {}): DecodedEvent {
    return {
      type: "akash.sink.v1.EventTotalsUpdated",
      attributes: {
        pending_amount: coin("0"),
        pending_count: '"0"',
        minted_amount: coin("0"),
        minted_count: '"0"',
        voided_amount: coin("0"),
        voided_count: '"0"',
        refund_pending_amount: coin("0"),
        refund_pending_count: '"0"',
        refunded_amount: coin("0"),
        refunded_count: '"0"',
        refunded_in_epoch: coin("0"),
        ...overrides
      }
    };
  }

  function coin(amount: string) {
    return JSON.stringify({ denom: "uakt", amount });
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

  function buildBlock(input: { txs?: Array<{ code?: number; events: DecodedEvent[] }>; blockEvents?: DecodedEvent[] }): DecodedBlock {
    return mock<DecodedBlock>({
      height: HEIGHT,
      transactions: (input.txs ?? []).map((tx, index) => mock<DecodedTransaction>({ index, code: tx.code ?? 0, events: tx.events })),
      blockEvents: input.blockEvents ?? []
    });
  }
});

describe(collectSinkAddresses.name, () => {
  it("collects the owners of the created transfers only", () => {
    const blocks: SinkBlockChanges[] = [
      {
        height: 1,
        totals: null,
        warnings: [],
        transferChanges: [
          { kind: "created", key: KEY, owner: "akash1first", recipient: RECIPIENT, amount: "1", ordinal: 0 },
          { kind: "mintConfirmed", key: KEY, ordinal: 1 }
        ]
      },
      {
        height: 2,
        totals: null,
        warnings: [],
        transferChanges: [
          { kind: "created", key: { height: 2, sequence: 1 }, owner: "akash1second", recipient: RECIPIENT, amount: "1", ordinal: 0 },
          { kind: "created", key: { height: 2, sequence: 2 }, owner: "akash1first", recipient: RECIPIENT, amount: "1", ordinal: 1 }
        ]
      }
    ];

    expect(collectSinkAddresses(blocks)).toEqual(new Set(["akash1first", "akash1second"]));
  });
});
