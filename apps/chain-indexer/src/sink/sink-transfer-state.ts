import type { sinkTransferStatus } from "@src/db/schema";

export type SinkTransferStatus = (typeof sinkTransferStatus.enumValues)[number];

export interface SinkTransferKey {
  height: number;
  sequence: number;
}

export interface SinkTransferState {
  status: SinkTransferStatus;
  hasVoidOrder: boolean;
}

export type SinkTransferResolution = "restart" | "confirmMint" | "confirmVoid";

export type SinkTransferStatusChange =
  | { kind: "voidOrdered" | "mintConfirmed" | "voidConfirmed" | "reportedWithoutSettlement" | "refunded"; key: SinkTransferKey }
  | { kind: "resolved"; key: SinkTransferKey; resolution: SinkTransferResolution };

/** A void order is remembered past the settlement it interrupts, so a transfer whose settlement restarts goes back to voided rather than pending. */
export function applySinkTransferChange(transfer: SinkTransferState, change: SinkTransferStatusChange): SinkTransferState {
  switch (change.kind) {
    case "voidOrdered":
      return { hasVoidOrder: true, status: transfer.status === "pending" ? "voided" : transfer.status };
    case "mintConfirmed":
      return { ...transfer, status: "minted" };
    case "voidConfirmed":
      return { ...transfer, status: "refund_pending" };
    case "reportedWithoutSettlement":
      return transfer.status === "refund_pending" ? { ...transfer, status: restartedStatus(transfer) } : transfer;
    case "refunded":
      return { ...transfer, status: "refunded" };
    case "resolved":
      return { ...transfer, status: resolvedStatus(transfer, change.resolution) };
  }
}

function resolvedStatus(transfer: SinkTransferState, resolution: SinkTransferResolution): SinkTransferStatus {
  if (resolution === "restart") {
    return restartedStatus(transfer);
  }
  if (resolution === "confirmMint") {
    return "minted";
  }
  return transfer.status === "refunded" ? "refunded" : "refund_pending";
}

function restartedStatus(transfer: SinkTransferState): SinkTransferStatus {
  return transfer.hasVoidOrder ? "voided" : "pending";
}
