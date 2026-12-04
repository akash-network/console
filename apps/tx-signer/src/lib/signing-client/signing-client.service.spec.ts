import { TxBody, TxRaw } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { LoggerService } from "@akashnetwork/logging";
import { sha256 } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { type Block, BroadcastTxError, type IndexedTx } from "@cosmjs/stargate";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AppConfigService } from "../../services/app-config/app-config.service";
import type { SigningStargateWithUnorderedSupportClient } from "../signing-stargate-client-factory/signing-stargate-client.factory";
import { minSignAndBroadcastDeadlineMs, type SignedTxRecorder, SigningClientService } from "./signing-client.service";
import { TxNotIncludedError, TxOutcomeUnknownError } from "./tx-outcome.error";

const DEFAULT_TTL_MS = 180_000;
const DEFAULT_RPC_REQUEST_TIMEOUT_MS = 10_000;

describe(SigningClientService.name, () => {
  it("signs and broadcasts a transaction and returns the recovered transaction", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockResolvedValue("broadcast-hash");

    const result = await service.signAndBroadcast(createMessages(1));

    expect(result.hash).toBe("broadcast-hash");
    expect(result.code).toBe(0);
    expect(client.signUnordered).toHaveBeenCalledTimes(1);
    expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
    expect(client.getTx).toHaveBeenCalledWith("broadcast-hash");
  });

  it("has each transaction recorded under the hash the chain knows it by before sending it", async () => {
    const steps: string[] = [];
    const recordSignedTx = vi.fn(async (txHash: string) => {
      steps.push(`recorded ${txHash}`);
    });
    const { service, client } = setup({ recordSignedTx });
    client.broadcastTxSync.mockImplementation(async bytes => {
      steps.push(`sent ${toHex(sha256(bytes)).toUpperCase()}`);
      return "broadcast-hash";
    });

    await service.signAndBroadcast(createMessages(1));

    const [txBytes] = client.broadcastTxSync.mock.calls[0];
    const txHash = toHex(sha256(txBytes)).toUpperCase();
    expect(steps).toEqual([`recorded ${txHash}`, `sent ${txHash}`]);
  });

  it("sends a transaction that could not be recorded, and reports which one", async () => {
    try {
      const failure = new Error("connection refused");
      const { service, client } = setup({ recordSignedTx: vi.fn().mockRejectedValue(failure) });
      client.broadcastTxSync.mockResolvedValue("broadcast-hash");
      const logError = vi.spyOn(LoggerService.prototype, "error");

      await expect(service.signAndBroadcast(createMessages(1))).resolves.toMatchObject({ hash: "broadcast-hash", code: 0 });

      const [txBytes] = client.broadcastTxSync.mock.calls[0];
      expect(logError).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_NOT_RECORDED", txHash: toHex(sha256(txBytes)).toUpperCase(), error: failure });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("reports no missing record when it was given nothing to record with", async () => {
    try {
      const { service } = setup();
      const logError = vi.spyOn(LoggerService.prototype, "error");

      await service.signAndBroadcast(createMessages(1));

      expect(logError).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("has every re-signed transaction recorded, since each one can land under its own hash", async () => {
    vi.useFakeTimers();
    try {
      const recordSignedTx = vi.fn().mockResolvedValue(undefined);
      const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 150_000, recordSignedTx });
      client.getTx.mockImplementation(async hash => (client.signUnordered.mock.calls.length > 1 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);
      await promise;

      const sentHashes = [...new Set(client.broadcastTxSync.mock.calls.map(([txBytes]) => toHex(sha256(txBytes)).toUpperCase()))];
      expect(sentHashes).toHaveLength(2);
      expect(recordSignedTx.mock.calls.map(([txHash]) => txHash)).toEqual(sentHashes);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("forwards the fee granter to the signing client", async () => {
    const { service, client } = setup();

    await service.signAndBroadcast(createMessages(1), { fee: { granter: "akash1granter" } });

    expect(client.signUnordered).toHaveBeenCalledWith(expect.anything(), { granter: "akash1granter" });
  });

  it("resolves multiple concurrent transactions independently", async () => {
    const { service, client } = setup();

    const results = await Promise.all(Array.from({ length: 4 }, (_, index) => service.signAndBroadcast(createMessages(index))));

    expect(results).toHaveLength(4);
    expect(results.every(tx => tx.code === 0)).toBe(true);
    expect(client.signUnordered).toHaveBeenCalledTimes(4);
    expect(client.broadcastTxSync).toHaveBeenCalledTimes(4);
  });

  it("treats an 'already exists in cache' broadcast error as a successful broadcast", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValue(new Error("tx already exists in cache: ..."));

    const result = await service.signAndBroadcast(createMessages(1));

    const [txBytes] = client.broadcastTxSync.mock.calls[0];
    const expectedHash = toHex(sha256(txBytes)).toUpperCase();
    expect(client.getTx).toHaveBeenCalledWith(expectedHash);
    expect(result.hash).toBe(expectedHash);
  });

  it("polls for a transaction the node never answered for, so a broadcast that timed out can still settle", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValue(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));

    const result = await service.signAndBroadcast(createMessages(1));

    const [txBytes] = client.broadcastTxSync.mock.calls[0];
    const expectedHash = toHex(sha256(txBytes)).toUpperCase();
    expect(client.getTx).toHaveBeenCalledWith(expectedHash);
    expect(result.hash).toBe(expectedHash);
  });

  it("reports a not-included outcome when a broadcast that timed out is followed by a transaction that never lands", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync.mockRejectedValue(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the same signed bytes again when the node never answered the broadcast, so a dropped connection does not lose the transaction", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync.mockRejectedValueOnce(new Error("Bad status on response: 500"));
      client.getTx.mockImplementation(async hash => (client.broadcastTxSync.mock.calls.length > 1 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      const result = await promise;
      const [[firstTxBytes], [resentTxBytes]] = client.broadcastTxSync.mock.calls;
      expect(resentTxBytes).toEqual(firstTxBytes);
      expect(result.hash).toBe(toHex(sha256(firstTxBytes)).toUpperCase());
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps sending the transaction while the node stays unreachable", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync
        .mockRejectedValueOnce(new Error("Bad status on response: 500"))
        .mockRejectedValueOnce(new Error("Bad status on response: 502"))
        .mockRejectedValueOnce(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
      client.getTx.mockImplementation(async hash => (client.broadcastTxSync.mock.calls.length > 3 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).resolves.toMatchObject({ code: 0 });
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops sending the transaction once the node accepts it", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync.mockRejectedValueOnce(new Error("Bad status on response: 500"));
      client.getTx.mockImplementation(async hash => (client.getTx.mock.calls.length > 3 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).resolves.toMatchObject({ code: 0 });
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops sending the transaction once the node refuses it, and still settles on a copy the node already holds", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync
        .mockRejectedValueOnce(new Error("Bad status on response: 500"))
        .mockRejectedValueOnce(new BroadcastTxError(19, "sdk", "tx already in mempool"));
      client.getTx.mockImplementation(async hash => (client.getTx.mock.calls.length > 3 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).resolves.toMatchObject({ code: 0 });
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send again within two blocks a transaction the node already holds in its cache", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000 });
      client.broadcastTxSync.mockRejectedValueOnce(new Error("tx already exists in cache: ..."));
      client.getTx.mockImplementation(async hash => (client.getTx.mock.calls.length > 2 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).resolves.toMatchObject({ code: 0 });
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends the same signed bytes again once an accepted transaction stays unseen for two blocks", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 30_000 });
      client.getTx.mockImplementation(async hash => (client.broadcastTxSync.mock.calls.length > 1 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(11_999);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3_000);

      await expect(promise).resolves.toMatchObject({ code: 0 });
      const [[firstTxBytes], [resentTxBytes]] = client.broadcastTxSync.mock.calls;
      expect(resentTxBytes).toEqual(firstTxBytes);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps sending an unseen transaction every two blocks while the node still holds it", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 40_000, singleAttempt: true });
      client.broadcastTxSync
        .mockResolvedValueOnce("broadcast-hash")
        .mockResolvedValueOnce("broadcast-hash")
        .mockRejectedValue(new Error("tx already exists in cache: ..."));
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the first two blocks from when a slow broadcast was sent rather than when it was answered", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 30_000 });
      client.broadcastTxSync.mockImplementationOnce(bytes => answerAfter(8_000, () => toHex(sha256(bytes))));
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(12_500);

      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps two blocks between re-sends when a re-send is slow to answer", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 30_000 });
      client.broadcastTxSync.mockResolvedValueOnce("broadcast-hash").mockImplementationOnce(() =>
        answerAfter(8_000, () => {
          throw new Error("tx already exists in cache: ...");
        })
      );
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(24_500);

      expect(client.broadcastTxSync).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send a copy once the transaction has expired, even while the poll window is still open", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 24_000, singleAttempt: true });
      client.broadcastTxSync.mockImplementationOnce(bytes => answerAfter(2_000, () => toHex(sha256(bytes))));
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send a copy past expiry while the node stays unreachable", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, singleAttempt: true });
      client.broadcastTxSync.mockImplementation(() =>
        answerAfter(4_000, () => {
          throw new Error("Bad status on response: 500");
        })
      );
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps sending an unseen transaction that carries no expiry for the whole poll window", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 30_000 });
      client.signUnordered.mockResolvedValue(
        TxRaw.fromPartial({
          bodyBytes: TxBody.encode(TxBody.fromPartial({ memo: "akash console" })).finish(),
          authInfoBytes: new Uint8Array([2]),
          signatures: [new Uint8Array([3])]
        })
      );
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops sending an unseen transaction once the node refuses the copy, and logs why", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 30_000, singleAttempt: true });
      const refusal = new BroadcastTxError(13, "sdk", "insufficient fee");
      client.broadcastTxSync.mockResolvedValueOnce("broadcast-hash").mockRejectedValue(refusal);
      client.getTx.mockResolvedValue(null);
      const logWarn = vi.spyOn(LoggerService.prototype, "warn");

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(2);
      expect(logWarn).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_RESEND_REFUSED", txHash: "broadcast-hash", error: refusal });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("does not let a failing transaction affect the others", async () => {
    const { service, client } = setup();
    client.signUnordered.mockImplementation(async messages => {
      if (messages.some(message => message.typeUrl === "/test.MsgFail")) {
        throw new Error("signing failed");
      }
      return signedTx();
    });

    const results = await Promise.allSettled([
      service.signAndBroadcast(createMessages(1)),
      service.signAndBroadcast([{ typeUrl: "/test.MsgFail", value: {} }]),
      service.signAndBroadcast(createMessages(2))
    ]);

    expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });

  it("reports an undecided outcome without retrying when the poll query itself fails", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockResolvedValue("broadcast-hash");
    client.getTx.mockRejectedValue(Object.assign(new Error("Invalid argument"), { code: "INVALID_ARGUMENT" }));

    const error = await service.signAndBroadcast(createMessages(1)).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(TxOutcomeUnknownError);
    expect(error).toMatchObject({ data: { outcome: "unknown", txHash: "broadcast-hash" } });
    expect(client.getTx).toHaveBeenCalledTimes(1);
  });

  it("reports an undecided outcome when the broadcast request fails without the node refusing the transaction", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValue(new Error("fetch failed"));

    const error = await service.signAndBroadcast(createMessages(1)).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(TxOutcomeUnknownError);
    expect(error).toMatchObject({ data: { outcome: "unknown", txHash: expect.stringMatching(/^[0-9A-F]{64}$/) } });
    expect(client.getTx).not.toHaveBeenCalled();
  });

  it("rejects with a not-included outcome once polling has outlasted the transaction TTL", async () => {
    vi.useFakeTimers();
    try {
      // ceil(10_000ms TTL × 1.2 window / 2_000ms poll interval) = 6 retries, so 1 initial + 6 = 7 getTx polls, then one read once the chain is past the expiry.
      const { service, client } = setup({ ttlMs: 10_000, singleAttempt: true });
      client.broadcastTxSync.mockResolvedValue("broadcast-hash");
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      await expect(promise).rejects.toMatchObject({ status: 502, data: { outcome: "not_included", txHash: "broadcast-hash" } });
      expect(client.getTx).toHaveBeenCalledTimes(8);
      expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-signs a fresh transaction with a new gas estimate when the first expires without being included", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 150_000 });
      client.getTx.mockImplementation(async hash => (client.signUnordered.mock.calls.length > 1 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));
      const logWarn = vi.spyOn(LoggerService.prototype, "warn");

      const promise = service.signAndBroadcast(createMessages(1), { fee: { granter: "akash1granter" } });
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      const [[firstTxBytes], [reSignedTxBytes]] = client.broadcastTxSync.mock.calls;
      const expiredTxHash = toHex(sha256(firstTxBytes));
      await expect(promise).resolves.toMatchObject({ hash: toHex(sha256(reSignedTxBytes)), code: 0 });
      expect(reSignedTxBytes).not.toEqual(firstTxBytes);
      expect(client.signUnordered).toHaveBeenCalledTimes(2);
      expect(client.signUnordered).toHaveBeenLastCalledWith(expect.anything(), { granter: "akash1granter", gas: undefined });
      expect(logWarn).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_NOT_INCLUDED_RETRY", attempt: 1, expiredTxHash });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("keeps re-signing expired transactions until the deadline cannot fit another attempt", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, deadlineMs: minSignAndBroadcastDeadlineMs(10_000, DEFAULT_RPC_REQUEST_TIMEOUT_MS) + 20_000 });
      client.getTx.mockResolvedValue(null);
      const logWarn = vi.spyOn(LoggerService.prototype, "warn");

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.signUnordered).toHaveBeenCalledTimes(2);
      expect(logWarn).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_RE_SIGN_BUDGET_EXHAUSTED", remainingMs: expect.any(Number) });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("does not re-sign an expired transaction when the deadline cannot fit another attempt", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, singleAttempt: true });
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
      expect(client.signUnordered).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects with an undecided outcome when the deadline cuts polling short of the transaction expiry", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 14_000 });
      client.broadcastTxSync.mockResolvedValue("broadcast-hash");
      client.signUnordered.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 8_000);
        return signedTx(10_000);
      });
      client.getTx.mockResolvedValue(null);

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
      await expect(promise).rejects.toMatchObject({ status: 504, data: { outcome: "unknown", txHash: "broadcast-hash" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops polling at the deadline rather than after a fixed number of attempts when each query is slow", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 60_000, deadlineMs: 20_000 });
      client.broadcastTxSync.mockResolvedValue("broadcast-hash");
      client.getTx.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 4_000));
        return null;
      });

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(120_000);

      await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
      expect(client.getTx).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not poll at all once the deadline has passed, and reports the outcome as undecided", async () => {
    vi.useFakeTimers();
    try {
      const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 5_000 });
      client.broadcastTxSync.mockResolvedValue("broadcast-hash");
      client.signUnordered.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 6_000);
        return signedTx(10_000);
      });

      const promise = service.signAndBroadcast(createMessages(1));
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
      expect(client.getTx).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-signs with a higher gas limit derived from the on-chain gasUsed when the transaction lands out of gas", async () => {
    const { service, client } = setup();
    client.getTx
      .mockResolvedValueOnce(outOfGasTx({ gasUsed: 100n, gasWanted: 80n }))
      .mockResolvedValueOnce(mock<IndexedTx>({ hash: "recovered", code: 0, height: 101 }));

    const result = await service.signAndBroadcast(createMessages(1));

    expect(client.signUnordered).toHaveBeenCalledTimes(2);
    // ceil(100 gasUsed × 1.3 margin) = 130.
    expect(client.signUnordered).toHaveBeenLastCalledWith(expect.anything(), { granter: undefined, gas: 130 });
    expect(result.code).toBe(0);
  });

  it("stops retrying and returns the out-of-gas transaction after exhausting the retry limit", async () => {
    const { service, client } = setup();
    client.getTx.mockResolvedValue(outOfGasTx({ gasUsed: 100n, gasWanted: 80n }));

    const result = await service.signAndBroadcast(createMessages(1));

    // 1 initial attempt + OUT_OF_GAS_RETRY_LIMIT (3) retries = 4 signs.
    expect(client.signUnordered).toHaveBeenCalledTimes(4);
    expect(result.code).toBe(11);
  });

  it("stops the out-of-gas recovery when the remaining budget cannot fit another attempt", async () => {
    const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 20_000 });
    client.getTx.mockResolvedValue(outOfGasTx({ gasUsed: 100n, gasWanted: 80n }));

    const result = await service.signAndBroadcast(createMessages(1));

    expect(client.signUnordered).toHaveBeenCalledTimes(1);
    expect(result.code).toBe(11);
  });

  it("does not retry a transaction that fails with a non-out-of-gas error", async () => {
    const { service, client } = setup();
    client.getTx.mockResolvedValue(mock<IndexedTx>({ hash: "failed", code: 5, gasUsed: 40n, gasWanted: 80n, height: 100 }));

    const result = await service.signAndBroadcast(createMessages(1));

    expect(client.signUnordered).toHaveBeenCalledTimes(1);
    expect(result.code).toBe(5);
  });

  it("re-signs with a higher gas limit when the broadcast is rejected out of gas at CheckTx", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValueOnce(
      new BroadcastTxError(11, "sdk", "out of gas in location: unordered tx; gasWanted: 40000, gasUsed: 50000: out of gas")
    );

    const result = await service.signAndBroadcast(createMessages(1));

    expect(client.signUnordered).toHaveBeenCalledTimes(2);
    // ceil(50000 gasUsed × 1.3 multiplier) = 65000.
    expect(client.signUnordered).toHaveBeenLastCalledWith(expect.anything(), { granter: undefined, gas: 65000 });
    expect(result.code).toBe(0);
  });

  it("throws the broadcast out-of-gas error after exhausting the retry limit", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValue(
      new BroadcastTxError(11, "sdk", "out of gas in location: unordered tx; gasWanted: 40000, gasUsed: 50000: out of gas")
    );

    await expect(service.signAndBroadcast(createMessages(1))).rejects.toThrow(BroadcastTxError);
    // 1 initial attempt + OUT_OF_GAS_RETRY_LIMIT (3) retries = 4 signs.
    expect(client.signUnordered).toHaveBeenCalledTimes(4);
  });

  it("does not retry a broadcast error that is not out of gas", async () => {
    const { service, client } = setup();
    client.broadcastTxSync.mockRejectedValue(new BroadcastTxError(13, "sdk", "insufficient fee"));

    await expect(service.signAndBroadcast(createMessages(1))).rejects.toThrow(BroadcastTxError);
    expect(client.signUnordered).toHaveBeenCalledTimes(1);
  });

  it("does not retry a code 11 broadcast error from another codespace whose log lacks the out-of-gas marker", async () => {
    const { service, client } = setup();
    // Some other module reuses error code 11; its log happens to carry gas figures but is not an out-of-gas abort.
    client.broadcastTxSync.mockRejectedValue(new BroadcastTxError(11, "othermodule", "rejected; gasWanted: 40000, gasUsed: 50000"));

    await expect(service.signAndBroadcast(createMessages(1))).rejects.toThrow(BroadcastTxError);
    expect(client.signUnordered).toHaveBeenCalledTimes(1);
    expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
  });

  it("does not retry a broadcast out-of-gas log whose gasUsed is below gasWanted", async () => {
    const { service, client } = setup();
    // A genuine out-of-gas abort consumes at least the whole limit; gasUsed < gasWanted marks a non-genuine or malformed log.
    client.broadcastTxSync.mockRejectedValue(new BroadcastTxError(11, "othermodule", "out of gas in location: unordered tx; gasWanted: 50000, gasUsed: 40000"));

    await expect(service.signAndBroadcast(createMessages(1))).rejects.toThrow(BroadcastTxError);
    expect(client.signUnordered).toHaveBeenCalledTimes(1);
    expect(client.broadcastTxSync).toHaveBeenCalledTimes(1);
  });

  function createMessages(seed: number): readonly EncodeObject[] {
    return [{ typeUrl: "/test.MsgTest", value: { seed } }];
  }

  describe("when the poll window ends without the transaction", () => {
    it("returns a transaction the node shows once it has committed a block past the expiry", async () => {
      vi.useFakeTimers();
      try {
        const { service, client } = setup({ ttlMs: 10_000 });
        client.broadcastTxSync.mockResolvedValue("broadcast-hash");
        client.getTx.mockImplementation(async hash => (client.getBlock.mock.calls.length > 0 ? mock<IndexedTx>({ hash, code: 0, height: 100 }) : null));

        const promise = service.signAndBroadcast(createMessages(1));
        await vi.advanceTimersByTimeAsync(60_000);

        await expect(promise).resolves.toMatchObject({ hash: "broadcast-hash", code: 0 });
      } finally {
        vi.useRealTimers();
      }
    });

    it("waits for the node to commit a block past the expiry before reporting the transaction not included", async () => {
      vi.useFakeTimers();
      try {
        const { service, client } = setup({ ttlMs: 10_000, singleAttempt: true });
        const expiresAt = new Date(Date.now() + 10_000);
        client.broadcastTxSync.mockResolvedValue("broadcast-hash");
        client.getTx.mockResolvedValue(null);
        client.getBlock.mockResolvedValueOnce(blockAt(new Date(expiresAt.getTime() - 6_000))).mockResolvedValueOnce(blockAt(expiresAt));

        const promise = service.signAndBroadcast(createMessages(1));
        promise.catch(() => {});
        await vi.advanceTimersByTimeAsync(60_000);

        await expect(promise).rejects.toBeInstanceOf(TxNotIncludedError);
        expect(client.getBlock).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it("reports an undecided outcome when the deadline comes before the node commits a block past the expiry", async () => {
      vi.useFakeTimers();
      try {
        const { service, client } = setup({ ttlMs: 10_000, deadlineMs: 40_000 });
        const expiresAt = new Date(Date.now() + 10_000);
        client.broadcastTxSync.mockResolvedValue("broadcast-hash");
        client.getTx.mockResolvedValue(null);
        client.getBlock.mockResolvedValue(blockAt(expiresAt));
        const logError = vi.spyOn(LoggerService.prototype, "error");

        const promise = service.signAndBroadcast(createMessages(1));
        promise.catch(() => {});
        await vi.advanceTimersByTimeAsync(120_000);

        await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
        expect(client.getTx).toHaveBeenCalledTimes(7);
        expect(client.getBlock).toHaveBeenCalledTimes(15);
        expect(logError).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_TX_OUTCOME_UNKNOWN", txHash: "broadcast-hash", expiresAt });
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    });

    it("reports an undecided outcome when the node cannot say which block it has committed", async () => {
      vi.useFakeTimers();
      try {
        const { service, client } = setup({ ttlMs: 10_000 });
        client.broadcastTxSync.mockResolvedValue("broadcast-hash");
        client.getTx.mockResolvedValue(null);
        const unreadable = new Error("socket hang up");
        client.getBlock.mockRejectedValue(unreadable);
        const logError = vi.spyOn(LoggerService.prototype, "error");

        const promise = service.signAndBroadcast(createMessages(1));
        promise.catch(() => {});
        await vi.advanceTimersByTimeAsync(60_000);

        await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
        expect(logError).toHaveBeenCalledWith({ event: "SIGN_AND_BROADCAST_TX_OUTCOME_UNKNOWN", txHash: "broadcast-hash", error: unreadable });
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    });

    it("reports an undecided outcome for a transaction that carries no expiry", async () => {
      vi.useFakeTimers();
      try {
        const { service, client } = setup({ ttlMs: 10_000 });
        client.signUnordered.mockResolvedValue(
          TxRaw.fromPartial({
            bodyBytes: TxBody.encode(TxBody.fromPartial({ memo: "akash console" })).finish(),
            authInfoBytes: new Uint8Array([2]),
            signatures: [new Uint8Array([3])]
          })
        );
        client.broadcastTxSync.mockResolvedValue("broadcast-hash");
        client.getTx.mockResolvedValue(null);

        const promise = service.signAndBroadcast(createMessages(1));
        promise.catch(() => {});
        await vi.advanceTimersByTimeAsync(60_000);

        await expect(promise).rejects.toBeInstanceOf(TxOutcomeUnknownError);
        expect(client.getBlock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  function signedTx(ttlMs = DEFAULT_TTL_MS) {
    const bodyBytes = TxBody.encode(TxBody.fromPartial({ memo: "akash console", unordered: true, timeoutTimestamp: new Date(Date.now() + ttlMs) })).finish();

    return TxRaw.fromPartial({ bodyBytes, authInfoBytes: new Uint8Array([2]), signatures: [new Uint8Array([3])] });
  }

  function answerAfter<T>(ms: number, answer: () => T): Promise<T> {
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(answer());
        } catch (error) {
          reject(error);
        }
      }, ms)
    );
  }

  function blockAt(time: Date) {
    return mock<Block>({ header: { time: time.toISOString() } });
  }

  function outOfGasTx(input: { gasUsed: bigint; gasWanted: bigint }) {
    return mock<IndexedTx>({ hash: "out-of-gas", code: 11, gasUsed: input.gasUsed, gasWanted: input.gasWanted, height: 100 });
  }

  function setup(input?: {
    ttlMs?: number;
    deadlineMs?: number;
    singleAttempt?: boolean;
    gasRecoveryMultiplier?: number;
    rpcRequestTimeoutMs?: number;
    recordSignedTx?: SignedTxRecorder;
  }) {
    const ttlMs = input?.ttlMs ?? DEFAULT_TTL_MS;
    const rpcRequestTimeoutMs = input?.rpcRequestTimeoutMs ?? DEFAULT_RPC_REQUEST_TIMEOUT_MS;
    const deadlineMs = input?.singleAttempt ? minSignAndBroadcastDeadlineMs(ttlMs, rpcRequestTimeoutMs) : input?.deadlineMs ?? 600_000;
    const config = mock<AppConfigService>({
      get: vi.fn().mockImplementation(key => {
        const values = {
          UNORDERED_TX_TTL_MS: ttlMs,
          SIGN_AND_BROADCAST_DEADLINE_MS: deadlineMs,
          GAS_RECOVERY_MULTIPLIER: input?.gasRecoveryMultiplier ?? 1.3,
          RPC_REQUEST_TIMEOUT_MS: rpcRequestTimeoutMs
        };
        return values[key as keyof typeof values];
      })
    });

    const client = mock<SigningStargateWithUnorderedSupportClient>({
      signUnordered: vi.fn().mockImplementation(async () => signedTx(ttlMs)),
      broadcastTxSync: vi.fn(async (bytes: Uint8Array) => toHex(sha256(bytes))),
      getTx: vi.fn(async (hash: string) => mock<IndexedTx>({ hash, code: 0, height: 100 })),
      getBlock: vi.fn(async () => blockAt(new Date()))
    });

    const service = new SigningClientService(client, config, undefined, input?.recordSignedTx);

    return { service, client, config };
  }
});
