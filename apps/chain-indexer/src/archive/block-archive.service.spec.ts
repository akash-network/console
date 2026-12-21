import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { RawBlockRecord } from "@src/archive/archive-layout";
import { BlockArchiveService } from "@src/archive/block-archive.service";
import { envSchema } from "@src/config/env.config";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcStatusResult } from "@src/rpc/rpc-types";

import { buildRawBlockRecord } from "@test/fakes/build-raw-block-record";
import { httpError, InMemoryObjectStore } from "@test/fakes/in-memory-object-store";

describe(BlockArchiveService.name, () => {
  it("reports enabled when constructed with a store", () => {
    const { service } = setup();

    expect(service.isEnabled()).toBe(true);
  });

  it("writes staged blocks under the zero-padded per-chain key", async () => {
    const { service, store } = setup();

    await service.putStagedBlockIfAbsent(buildRawBlockRecord(1_234));

    expect([...store.objects.keys()]).toEqual(["raw-blocks/sandbox-01/blocks/0000001234.json.zst"]);
  });

  it("writes chunks under the zero-padded per-chain range key", async () => {
    const { service, store } = setup();

    await service.putChunkIfAbsent({ start: 2_000, end: 2_999 }, buildChunkRecords(2_000, 2_999));

    expect([...store.objects.keys()]).toEqual(["raw-blocks/sandbox-01/chunks/0000002000-0000002999.ndjson.zst"]);
  });

  it("rejects a chunk put whose records do not cover the range", async () => {
    const { service, store } = setup();

    await expect(service.putChunkIfAbsent({ start: 2_000, end: 2_999 }, [buildRawBlockRecord(2_000)])).rejects.toThrow("1000 records");

    expect(store.objects.size).toBe(0);
  });

  it("finds the lowest staged height, whatever order the blocks were staged in", async () => {
    const { service } = setup();
    await service.putChunkIfAbsent({ start: 1, end: 999 }, buildChunkRecords(1, 999));
    await service.putStagedBlockIfAbsent(buildRawBlockRecord(10_500));
    await service.putStagedBlockIfAbsent(buildRawBlockRecord(9_999));

    await expect(service.oldestStagedHeight()).resolves.toBe(9_999);
  });

  it("finds the lowest staged height within a range, ignoring blocks staged below and above it", async () => {
    const { service } = setup();
    await Promise.all([1_999, 2_999, 3_000].map(height => service.putStagedBlockIfAbsent(buildRawBlockRecord(height))));

    await expect(service.oldestStagedHeight({ start: 2_000, end: 2_999 })).resolves.toBe(2_999);
  });

  it("finds no staged height within a range that has none staged", async () => {
    const { service } = setup();
    await Promise.all([1_999, 3_000].map(height => service.putStagedBlockIfAbsent(buildRawBlockRecord(height))));

    await expect(service.oldestStagedHeight({ start: 2_000, end: 2_999 })).resolves.toBeNull();
  });

  it("finds no staged height when only chunks are archived", async () => {
    const { service } = setup();
    await service.putChunkIfAbsent({ start: 1, end: 999 }, buildChunkRecords(1, 999));

    await expect(service.oldestStagedHeight()).resolves.toBeNull();
  });

  it("tells a range with a chunk from one without", async () => {
    const { service } = setup();
    await service.putChunkIfAbsent({ start: 2_000, end: 2_999 }, buildChunkRecords(2_000, 2_999));

    await expect(service.hasChunk({ start: 2_000, end: 2_999 })).resolves.toBe(true);
    await expect(service.hasChunk({ start: 3_000, end: 3_999 })).resolves.toBe(false);
  });

  it("round-trips a staged block", async () => {
    const { service } = setup();
    const record = buildRawBlockRecord(42);

    await service.putStagedBlockIfAbsent(record);

    await expect(service.getStagedBlock(42)).resolves.toEqual(record);
  });

  it("round-trips a chunk", async () => {
    const { service } = setup();
    const records = buildChunkRecords(2_000, 2_999);

    await service.putChunkIfAbsent({ start: 2_000, end: 2_999 }, records);

    await expect(service.getChunk({ start: 2_000, end: 2_999 })).resolves.toEqual(records);
  });

  it("logs the bucket when enabled", () => {
    const { service, logger } = setup();

    service.logState();

    expect(logger.info).toHaveBeenCalledWith({ event: "ARCHIVE_ENABLED", bucket: "raw-blocks" });
  });

  it("keeps the original object when the same staged block is put twice", async () => {
    const { service, store } = setup();
    const original = buildRawBlockRecord(42);
    const replay = { ...buildRawBlockRecord(42), block_results: { height: "42", txs_results: [{ code: 1 }] } };

    await service.putStagedBlockIfAbsent(original);
    await expect(service.putStagedBlockIfAbsent(replay)).resolves.toBeUndefined();

    await expect(service.getStagedBlock(42)).resolves.toEqual(original);
    expect(store.objects.size).toBe(1);
  });

  describe("putVerifiedStagedBlock", () => {
    it("stages a block under its per-chain key when none is staged", async () => {
      const { service, store, logger } = setup();

      await service.putVerifiedStagedBlock(buildRawBlockRecord(42));

      expect([...store.objects.keys()]).toEqual(["raw-blocks/sandbox-01/blocks/0000000042.json.zst"]);
      await expect(service.getStagedBlock(42)).resolves.toEqual(buildRawBlockRecord(42));
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("keeps an already staged copy of the same block", async () => {
      const { service, logger } = setup();
      const staged = withParent(buildRawBlockRecord(42), "PARENT-41");
      await service.putStagedBlockIfAbsent(staged);

      const sameBlockOtherCase = withParent(buildRawBlockRecord(42), "parent-41");

      await service.putVerifiedStagedBlock({
        ...sameBlockOtherCase,
        block: { ...sameBlockOtherCase.block, block_id: { hash: "hash-42" } },
        block_results: { height: "42", txs_results: [{ code: 1 }] }
      });

      await expect(service.getStagedBlock(42)).resolves.toEqual(staged);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("replaces a staged block with a different hash and logs both hashes", async () => {
      const { service, store, logger } = setup();
      await service.putStagedBlockIfAbsent({ ...buildRawBlockRecord(42), block: { ...buildRawBlockRecord(42).block, block_id: { hash: "FORKED-42" } } });
      const verified = buildRawBlockRecord(42);

      await service.putVerifiedStagedBlock(verified);

      await expect(service.getStagedBlock(42)).resolves.toEqual(verified);
      expect(store.objects.size).toBe(1);
      expect(logger.warn).toHaveBeenCalledWith({ event: "ARCHIVE_STAGED_BLOCK_REPLACED", height: 42, stagedHash: "FORKED-42", verifiedHash: "HASH-42" });
    });

    it("keeps a staged copy of a block that names no parent", async () => {
      const { service, logger } = setup();
      await service.putStagedBlockIfAbsent(buildRawBlockRecord(1));

      await service.putVerifiedStagedBlock(buildRawBlockRecord(1));

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("replaces a staged block that names a parent the verified block does not", async () => {
      const { service } = setup();
      await service.putStagedBlockIfAbsent(withParent(buildRawBlockRecord(42), "FORKED-41"));

      await service.putVerifiedStagedBlock(buildRawBlockRecord(42));

      await expect(service.getStagedBlock(42)).resolves.toEqual(buildRawBlockRecord(42));
    });

    it("replaces a staged block with the same hash but a different parent", async () => {
      const { service } = setup();
      await service.putStagedBlockIfAbsent(withParent(buildRawBlockRecord(42), "FORKED-41"));
      const verified = withParent(buildRawBlockRecord(42), "HASH-41");

      await service.putVerifiedStagedBlock(verified);

      await expect(service.getStagedBlock(42)).resolves.toEqual(verified);
    });

    it("replaces a staged object that no longer decodes", async () => {
      const { service, store, logger } = setup();
      store.objects.set("raw-blocks/sandbox-01/blocks/0000000042.json.zst", Buffer.from("not zstd"));

      await service.putVerifiedStagedBlock(buildRawBlockRecord(42));

      await expect(service.getStagedBlock(42)).resolves.toEqual(buildRawBlockRecord(42));
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "ARCHIVE_STAGED_BLOCK_REPLACED", stagedHash: null }));
    });

    it("writes the block when the staged copy disappears between the conflict and the read", async () => {
      const { service, store } = setup();
      await service.putStagedBlockIfAbsent(buildRawBlockRecord(42));
      store.failNextDownloadWith = httpError(404, "compacted meanwhile");

      await service.putVerifiedStagedBlock(buildRawBlockRecord(42));

      await expect(service.getStagedBlock(42)).resolves.toEqual(buildRawBlockRecord(42));
    });

    it("propagates a failure to read the staged copy", async () => {
      const { service, store } = setup();
      await service.putStagedBlockIfAbsent(buildRawBlockRecord(42));
      store.failNextDownloadWith = httpError(503, "unavailable");

      await expect(service.putVerifiedStagedBlock(buildRawBlockRecord(42))).rejects.toThrow("unavailable");
    });
  });

  it("returns null for a missing chunk", async () => {
    const { service } = setup();

    await expect(service.getChunk({ start: 0, end: 999 })).resolves.toBeNull();
  });

  it("returns null for a missing staged block", async () => {
    const { service } = setup();

    await expect(service.getStagedBlock(7)).resolves.toBeNull();
  });

  it("propagates non-404 download errors", async () => {
    const { service, store } = setup();
    store.failNextDownloadWith = httpError(500, "backend blew up");

    await expect(service.getChunk({ start: 0, end: 999 })).rejects.toThrow("backend blew up");
  });

  it("propagates non-412 save errors", async () => {
    const { service, store } = setup();
    store.failNextSaveWith = httpError(503, "unavailable");

    await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).rejects.toThrow("unavailable");
  });

  it("deletes staged blocks best-effort without throwing on failures", async () => {
    const { service, store, logger } = setup();
    await service.putStagedBlockIfAbsent(buildRawBlockRecord(1));
    await service.putStagedBlockIfAbsent(buildRawBlockRecord(2));
    store.failNextDeleteWith = httpError(503, "unavailable");

    await expect(service.deleteStagedBlocks([1, 2, 3])).resolves.toBeUndefined();

    expect(store.objects.size).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "ARCHIVE_STAGED_DELETE_FAILED" }));
  });

  it("deletes no staged block once the signal is aborted", async () => {
    const { service, store } = setup();
    await service.putStagedBlockIfAbsent(buildRawBlockRecord(1));
    const controller = new AbortController();
    controller.abort();

    await service.deleteStagedBlocks([1], controller.signal);

    expect(store.objects.size).toBe(1);
  });

  it("stops deleting staged blocks at the batch after the signal is aborted", async () => {
    const { service, store } = setup();
    const heights = Array.from({ length: 30 }, (_, index) => index + 1);
    await Promise.all(heights.map(height => service.putStagedBlockIfAbsent(buildRawBlockRecord(height))));
    const controller = new AbortController();
    store.onDelete = () => controller.abort();

    await service.deleteStagedBlocks(heights, controller.signal);

    expect(store.objects.size).toBe(5);
  });

  it("skips staged deletes when the chain id cannot be resolved", async () => {
    const { service, pool, logger } = setup();
    pool.getStatus.mockRejectedValue(new Error("rpc down"));

    await expect(service.deleteStagedBlocks([1])).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "ARCHIVE_STAGED_DELETE_FAILED", reason: "chain id unavailable" }));
  });

  it("fetches the chain id once across concurrent puts", async () => {
    const { service, pool } = setup();

    await Promise.all([service.putStagedBlockIfAbsent(buildRawBlockRecord(1)), service.putStagedBlockIfAbsent(buildRawBlockRecord(2))]);

    expect(pool.getStatus).toHaveBeenCalledTimes(1);
  });

  it("refetches the chain id after a failed status call", async () => {
    const { service, pool } = setup();
    pool.getStatus.mockRejectedValueOnce(new Error("rpc down"));

    await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).rejects.toThrow("rpc down");
    await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).resolves.toBeUndefined();

    expect(pool.getStatus).toHaveBeenCalledTimes(2);
  });

  it("refetches the chain id after a malformed status response poisons the first call", async () => {
    const { service, pool } = setup();
    pool.getStatus.mockResolvedValueOnce({ sync_info: { latest_block_height: "1" } } as unknown as RpcStatusResult);

    await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).rejects.toThrow();
    await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).resolves.toBeUndefined();

    expect(pool.getStatus).toHaveBeenCalledTimes(2);
  });

  describe("when the archive is disabled", () => {
    it("reports disabled", () => {
      const { service } = setup({ disabled: true });

      expect(service.isEnabled()).toBe(false);
    });

    it("rejects reads and writes", async () => {
      const { service } = setup({ disabled: true });

      await expect(service.getChunk({ start: 0, end: 999 })).rejects.toThrow("disabled");
      await expect(service.putStagedBlockIfAbsent(buildRawBlockRecord(1))).rejects.toThrow("disabled");
    });

    it("resolves staged deletes as a no-op", async () => {
      const { service } = setup({ disabled: true });

      await expect(service.deleteStagedBlocks([1])).resolves.toBeUndefined();
    });

    it("logs the disabled state", () => {
      const { service, logger } = setup({ disabled: true });

      service.logState();

      expect(logger.info).toHaveBeenCalledWith({ event: "ARCHIVE_DISABLED" });
    });
  });

  function setup(input?: { disabled?: boolean }) {
    const store = new InMemoryObjectStore();
    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      ARCHIVE_BUCKET: input?.disabled ? "" : "raw-blocks"
    });
    const pool = mock<RpcClientPool>();
    pool.getStatus.mockResolvedValue({
      node_info: { network: "sandbox-01" },
      sync_info: { latest_block_height: "1", latest_block_time: "2026-01-01T00:00:00Z" }
    });
    const logger = mock<LoggerService>();
    const service = new BlockArchiveService(input?.disabled ? null : store, config, pool, logger);
    return { service, store, pool, logger };
  }

  function buildChunkRecords(fromHeight: number, toHeight: number): RawBlockRecord[] {
    return Array.from({ length: toHeight - fromHeight + 1 }, (_, index) => buildRawBlockRecord(fromHeight + index));
  }

  function withParent(record: RawBlockRecord, parentHash: string): RawBlockRecord {
    return {
      ...record,
      block: { ...record.block, block: { ...record.block.block, header: { ...record.block.block.header, last_block_id: { hash: parentHash } } } }
    };
  }
});
