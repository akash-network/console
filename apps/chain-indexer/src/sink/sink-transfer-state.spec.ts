import { describe, expect, it } from "vitest";

import type { SinkTransferState, SinkTransferStatus, SinkTransferStatusChange } from "@src/sink/sink-transfer-state";
import { applySinkTransferChange } from "@src/sink/sink-transfer-state";

const KEY = { height: 29448411, sequence: 1 };
const ALL_STATUSES: SinkTransferStatus[] = ["pending", "minted", "voided", "refund_pending", "refunded"];

describe(applySinkTransferChange.name, () => {
  describe("voidOrdered", () => {
    it("voids a pending transfer and records the void order", () => {
      expect(apply({ status: "pending", hasVoidOrder: false }, { kind: "voidOrdered" })).toEqual({ status: "voided", hasVoidOrder: true });
    });

    it.each(["minted", "voided", "refund_pending", "refunded"] as const)("records the void order on a %s transfer without changing its status", status => {
      expect(apply({ status, hasVoidOrder: false }, { kind: "voidOrdered" })).toEqual({ status, hasVoidOrder: true });
    });
  });

  it.each(ALL_STATUSES)("marks a %s transfer as minted once its mint is confirmed", status => {
    expect(apply({ status, hasVoidOrder: true }, { kind: "mintConfirmed" })).toEqual({ status: "minted", hasVoidOrder: true });
  });

  it.each(ALL_STATUSES)("marks a %s transfer as awaiting its refund once its void is confirmed", status => {
    expect(apply({ status, hasVoidOrder: false }, { kind: "voidConfirmed" })).toEqual({ status: "refund_pending", hasVoidOrder: false });
  });

  it.each(ALL_STATUSES)("marks a %s transfer as refunded once its refund is paid", status => {
    expect(apply({ status, hasVoidOrder: true }, { kind: "refunded" })).toEqual({ status: "refunded", hasVoidOrder: true });
  });

  describe("reportedWithoutSettlement", () => {
    it("returns a transfer awaiting its refund to pending when it has no void order", () => {
      expect(apply({ status: "refund_pending", hasVoidOrder: false }, { kind: "reportedWithoutSettlement" })).toEqual({
        status: "pending",
        hasVoidOrder: false
      });
    });

    it("returns a transfer awaiting its refund to voided when it has a void order", () => {
      expect(apply({ status: "refund_pending", hasVoidOrder: true }, { kind: "reportedWithoutSettlement" })).toEqual({
        status: "voided",
        hasVoidOrder: true
      });
    });

    it.each(["pending", "minted", "voided", "refunded"] as const)("leaves a %s transfer unchanged", status => {
      expect(apply({ status, hasVoidOrder: true }, { kind: "reportedWithoutSettlement" })).toEqual({ status, hasVoidOrder: true });
    });
  });

  describe("resolved", () => {
    it.each(ALL_STATUSES)("restarts a %s transfer as pending when it has no void order", status => {
      expect(apply({ status, hasVoidOrder: false }, { kind: "resolved", resolution: "restart" })).toEqual({ status: "pending", hasVoidOrder: false });
    });

    it.each(ALL_STATUSES)("restarts a %s transfer as voided when it has a void order", status => {
      expect(apply({ status, hasVoidOrder: true }, { kind: "resolved", resolution: "restart" })).toEqual({ status: "voided", hasVoidOrder: true });
    });

    it.each(ALL_STATUSES)("marks a %s transfer as minted when governance confirms the mint", status => {
      expect(apply({ status, hasVoidOrder: true }, { kind: "resolved", resolution: "confirmMint" })).toEqual({ status: "minted", hasVoidOrder: true });
    });

    it.each(["pending", "minted", "voided", "refund_pending"] as const)(
      "marks a %s transfer as awaiting its refund when governance confirms the void",
      status => {
        expect(apply({ status, hasVoidOrder: true }, { kind: "resolved", resolution: "confirmVoid" })).toEqual({
          status: "refund_pending",
          hasVoidOrder: true
        });
      }
    );

    it("keeps a refunded transfer refunded when governance confirms the void", () => {
      expect(apply({ status: "refunded", hasVoidOrder: true }, { kind: "resolved", resolution: "confirmVoid" })).toEqual({
        status: "refunded",
        hasVoidOrder: true
      });
    });
  });

  function apply(
    transfer: SinkTransferState,
    change: { kind: Exclude<SinkTransferStatusChange["kind"], "resolved"> } | { kind: "resolved"; resolution: "restart" | "confirmMint" | "confirmVoid" }
  ) {
    return applySinkTransferChange(transfer, { ...change, key: KEY });
  }
});
