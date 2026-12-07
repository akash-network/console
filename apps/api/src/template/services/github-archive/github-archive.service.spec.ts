import { mock } from "@akashnetwork/dev-config/test/mock";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { gzipSync } from "node:zlib";
import { createSync, WriteEntry } from "tar";

import { cacheRegistry } from "@src/caching/cache-registry";
import type { CreateLogger } from "@src/core";
import { GitHubArchiveService } from "./github-archive.service";

const BEYOND_ALL_RETRY_BACKOFFS_MS = 60_000;
const TAR_BLOCK_BYTES = 512;
const BYTE_ORDER_MARK = "\uFEFF";

describe(GitHubArchiveService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("getArchive with fileFilter", () => {
    it("only stores content for files matching the filter", async () => {
      const { service, installArchive } = setup();
      await installArchive({
        "root/readme.md": "# Hello",
        "root/deploy.yaml": "deploy content",
        "root/large-binary.bin": "should be skipped",
        "root/src/index.ts": "should also be skipped"
      });

      const filter = (relativePath: string) => {
        const name = relativePath.split("/").pop()?.toLowerCase() ?? "";
        return name === "readme.md" || name === "deploy.yaml";
      };

      const reader = await service.getArchive("owner", "repo", "ref", filter);

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(await reader.readFile("deploy.yaml")).toBe("deploy content");
      expect(await reader.readFile("large-binary.bin")).toBeNull();
      expect(await reader.readFile("src/index.ts")).toBeNull();
    });

    it("preserves directory listings regardless of filter", async () => {
      const { service, installArchive } = setup();
      await installArchive({
        "root/sub/readme.md": "content",
        "root/sub/image.png": "binary data",
        "root/sub/nested/file.txt": "text"
      });

      const filter = (relativePath: string) => relativePath.endsWith("readme.md");

      const reader = await service.getArchive("owner", "repo", "ref", filter);

      const subEntries = reader.listDirectory("sub");
      const entryNames = subEntries.map(e => e.name);
      expect(entryNames).toContain("readme.md");
      expect(entryNames).toContain("image.png");
      expect(entryNames).toContain("nested");
    });

    it("consults the filter for files only", async () => {
      const { service, installArchive } = setup();
      await installArchive({ "root/sub/readme.md": "content" });
      const filter = vi.fn(() => true);

      await service.getArchive("owner", "repo", "ref", filter);

      expect(filter.mock.calls).toEqual([["sub/readme.md"]]);
    });

    it("returns null for readFile on filtered-out files", async () => {
      const { service, installArchive } = setup();
      await installArchive({
        "root/keep.md": "kept",
        "root/skip.txt": "skipped"
      });

      const filter = (relativePath: string) => relativePath.endsWith(".md");

      const reader = await service.getArchive("owner", "repo", "ref", filter);

      expect(await reader.readFile("keep.md")).toBe("kept");
      expect(await reader.readFile("skip.txt")).toBeNull();
    });
  });

  describe("getArchive without fileFilter", () => {
    it("extracts all files when no filter is provided", async () => {
      const { service, installArchive } = setup();
      await installArchive({
        "root/readme.md": "# Hello",
        "root/image.png": "binary data",
        "root/src/index.ts": "code"
      });

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(await reader.readFile("image.png")).toBe("binary data");
      expect(await reader.readFile("src/index.ts")).toBe("code");
    });

    it("lists the entries under the archive root without the root itself", async () => {
      const { service, installArchive } = setup();
      await installArchive({ "root/readme.md": "# Hello", "root/sub/deploy.yaml": "deploy content" });

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(reader.listDirectory("")).toEqual([
        { name: "sub", path: "sub", type: "dir" },
        { name: "readme.md", path: "readme.md", type: "file" }
      ]);
    });

    it("keeps the full path of an entry outside the archive root", async () => {
      const { service, installArchive } = setup();
      await installArchive({ "root/readme.md": "# Hello", "other/notes.md": "notes" });

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(await reader.readFile("other/notes.md")).toBe("notes");
      expect(await reader.readFile("notes.md")).toBeNull();
    });

    it("keeps a leading byte order mark in file content", async () => {
      const { service, installArchive } = setup();
      await installArchive({ "root/readme.md": `${BYTE_ORDER_MARK}# Hello` });

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe(`${BYTE_ORDER_MARK}# Hello`);
    });

    it("skips an entry whose header is corrupt and keeps the entries after it", async () => {
      const { service, fetchSpy, createTarBuffer, gzippedResponse } = setup();
      const tar = createTarBuffer({ "root/corrupt.md": "lost", "root/readme.md": "# Hello" });
      const corruptEntryHeaderOffset = TAR_BLOCK_BYTES;
      tar[corruptEntryHeaderOffset] ^= 0xff;
      fetchSpy.mockResolvedValue(gzippedResponse(tar));

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(await reader.readFile("corrupt.md")).toBeNull();
    });
  });

  describe("cache byte accounting", () => {
    it("charges the cached archive the bytes it retained", async () => {
      const { service, installArchive, cacheStats } = setup();
      await installArchive({ "root/readme.md": "# Hello" });

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(reader.retainedBytes).toBeGreaterThan(0);
      expect(cacheStats()).toMatchObject({ entryCount: 1, calculatedSizeBytes: reader.retainedBytes });
    });

    it("leaves the content of filtered-out files out of the charge", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      const skippedContent = "0123456789";
      const files = { "root/readme.md": "# Hello", "root/skip.txt": skippedContent };
      fetchSpy.mockImplementation(async () => archiveResponse(files));

      const filtered = await service.getArchive("owner", "repo", "filtered", (relativePath: string) => relativePath.endsWith(".md"));
      const unfiltered = await service.getArchive("owner", "repo", "unfiltered");

      expect(unfiltered.retainedBytes - filtered.retainedBytes).toBe(skippedContent.length);
    });
  });

  describe("cache byte bounds", () => {
    const ARCHIVE_CONTENT = "x".repeat(1500);

    it("evicts the least recently used archive once the cached archives exceed the total byte bound", async () => {
      const maxTotalBytes = 3000;
      const { service, fetchSpy, archiveResponse, cacheStats } = setup({ maxTotalBytes, maxEntryBytes: 2000 });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": ARCHIVE_CONTENT }));

      const first = await service.getArchive("owner", "repo", "first");
      await service.getArchive("owner", "repo", "second");
      await service.getArchive("owner", "repo", "first");

      expect(first.retainedBytes * 2).toBeGreaterThan(maxTotalBytes);
      expect(cacheStats()).toMatchObject({ entryCount: 1 });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("keeps every archive that fits within the total byte bound", async () => {
      const { service, fetchSpy, archiveResponse, cacheStats } = setup({ maxTotalBytes: 8000, maxEntryBytes: 2000 });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": ARCHIVE_CONTENT }));

      await service.getArchive("owner", "repo", "first");
      await service.getArchive("owner", "repo", "second");
      await service.getArchive("owner", "repo", "first");

      expect(cacheStats()).toMatchObject({ entryCount: 2 });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("shares one download between concurrent callers even when a limit sits below the nominal entry charge", async () => {
      const { service, fetchSpy, archiveResponse } = setup({ maxTotalBytes: 2000, maxEntryBytes: 900 });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": "# Hello" }));

      const [first, second] = await Promise.all([service.getArchive("owner", "repo", "ref"), service.getArchive("owner", "repo", "ref")]);

      expect(first).toBe(second);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("returns an archive too large to keep and warns instead of caching it", async () => {
      const maxEntryBytes = 1000;
      const { service, logger, fetchSpy, archiveResponse, cacheStats } = setup({ maxEntryBytes });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": ARCHIVE_CONTENT }));

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe(ARCHIVE_CONTENT);
      expect(cacheStats()).toMatchObject({ entryCount: 0 });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "ARCHIVE_TOO_LARGE_TO_CACHE",
        cacheKey: "owner/repo/ref:unfiltered",
        retainedBytes: reader.retainedBytes,
        maxArchiveBytes: maxEntryBytes
      });
    });

    it("warns once per key however many lookups re-parse the same oversized archive", async () => {
      const { service, logger, fetchSpy, archiveResponse } = setup({ maxEntryBytes: 1000 });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": ARCHIVE_CONTENT }));

      await service.getArchive("owner", "repo", "ref");
      await service.getArchive("owner", "repo", "ref");

      expect(logger.warn).toHaveBeenCalledTimes(1);
    });

    it("warns again for an archive still too large after the cache is cleared", async () => {
      const { service, logger, fetchSpy, archiveResponse } = setup({ maxEntryBytes: 1000 });
      fetchSpy.mockImplementation(async () => archiveResponse({ "root/readme.md": ARCHIVE_CONTENT }));

      await service.getArchive("owner", "repo", "ref");
      service.clearCache();
      await service.getArchive("owner", "repo", "ref");

      expect(logger.warn).toHaveBeenCalledTimes(2);
    });
  });

  describe("download resilience", () => {
    it("retries when a download fails and succeeds on a later attempt", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      fetchSpy.mockRejectedValueOnce(new Error("socket hang up")).mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("gives up after exhausting all attempts and reports the last error", async () => {
      const { service, fetchSpy } = setup();
      fetchSpy.mockRejectedValue(new Error("socket hang up"));

      const failed = expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow("socket hang up");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);

      await failed;
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("does not retry when github reports the archive is unavailable", async () => {
      const { service, fetchSpy } = setup();
      fetchSpy.mockResolvedValue(new Response(null, { status: 404, statusText: "Not Found" }));

      await expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow("404 Not Found");
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("retries when the response body fails part way through the download", async () => {
      const { service, fetchSpy, archiveResponse, tarGzChunks } = setup();
      const truncated = tarGzChunks({ "root/readme.md": "# Hello" }).slice(0, 2);
      fetchSpy
        .mockResolvedValueOnce(
          new Response(
            new ReadableStream({
              pull(controller) {
                const chunk = truncated.shift();
                if (chunk) return controller.enqueue(chunk);
                controller.error(new TypeError("terminated"));
              }
            })
          )
        )
        .mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries when the archive ends part way through an entry", async () => {
      const { service, fetchSpy, archiveResponse, createTarBuffer, gzippedResponse } = setup();
      const tar = createTarBuffer({ "root/readme.md": "# Hello" });
      const readmeBodyOffset = 2 * TAR_BLOCK_BYTES;
      fetchSpy
        .mockResolvedValueOnce(gzippedResponse(tar.subarray(0, readmeBodyOffset + 2)))
        .mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("gives up with the damaged archive error once every attempt is cut off", async () => {
      const { service, fetchSpy, createTarBuffer, gzippedResponse } = setup();
      const tar = createTarBuffer({ "root/readme.md": "# Hello" });
      const readmeBodyOffset = 2 * TAR_BLOCK_BYTES;
      fetchSpy.mockImplementation(async () => gzippedResponse(tar.subarray(0, readmeBodyOffset + 2)));

      const failed = expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow("TAR_BAD_ARCHIVE: Truncated input");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);

      await failed;
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("retries when fetch itself fails at the transport level", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      const transportFailure = new TypeError("fetch failed");
      transportFailure.cause = new Error("HeadersTimeoutError");
      fetchSpy.mockRejectedValueOnce(transportFailure).mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries a TimeoutError raised by an aborted fetch", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      fetchSpy
        .mockRejectedValueOnce(new DOMException("The operation was aborted due to timeout", "TimeoutError"))
        .mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("cancels the response body when extraction fails so the connection is released", async () => {
      const { service, fetchSpy } = setup();
      const cancelSource = vi.fn();
      fetchSpy.mockImplementation(() =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.enqueue(new Uint8Array(1024));
              },
              cancel: cancelSource
            })
          )
        )
      );

      const failed = expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      await failed;

      expect(cancelSource).toHaveBeenCalled();
    });

    it("retries when github rate limits the download", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      fetchSpy
        .mockResolvedValueOnce(new Response(null, { status: 429, statusText: "Too Many Requests" }))
        .mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("retries when github fails the download with a server error", async () => {
      const { service, fetchSpy, archiveResponse } = setup();
      fetchSpy
        .mockResolvedValueOnce(new Response(null, { status: 502, statusText: "Bad Gateway" }))
        .mockResolvedValueOnce(archiveResponse({ "root/readme.md": "# Hello" }));

      const archive = service.getArchive("owner", "repo", "ref");
      await vi.advanceTimersByTimeAsync(BEYOND_ALL_RETRY_BACKOFFS_MS);
      const reader = await archive;

      expect(await reader.readFile("readme.md")).toBe("# Hello");
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("aborts when the response body goes silent part way through the download", async () => {
      const { service, fetchSpy, tarGzChunks } = setup();
      const [firstChunk] = tarGzChunks({ "root/readme.md": "# Hello" });
      fetchSpy.mockImplementation((_url, init) => {
        const signal = (init as RequestInit).signal!;
        return Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
                controller.enqueue(firstChunk);
              }
            })
          )
        );
      });

      const stalled = expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow("received no data for 30000ms");
      await vi.advanceTimersByTimeAsync(3 * 30_000 + BEYOND_ALL_RETRY_BACKOFFS_MS);

      await stalled;
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("aborts a download that stops producing data", async () => {
      const { service, fetchSpy } = setup();
      fetchSpy.mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            const signal = (init as RequestInit).signal!;
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          })
      );

      const stalled = expect(service.getArchive("owner", "repo", "ref")).rejects.toThrow("received no data for 30000ms");
      await vi.advanceTimersByTimeAsync(3 * 30_000 + BEYOND_ALL_RETRY_BACKOFFS_MS);

      await stalled;
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it("keeps downloading while data keeps arriving past the stall timeout", async () => {
      const { service, fetchSpy, tarGzChunks } = setup();
      const chunks = tarGzChunks({ "root/readme.md": "# Hello" });
      fetchSpy.mockImplementation(() =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              async pull(controller) {
                const chunk = chunks.shift();
                if (!chunk) return controller.close();
                await vi.advanceTimersByTimeAsync(20_000);
                controller.enqueue(chunk);
              }
            })
          )
        )
      );

      const reader = await service.getArchive("owner", "repo", "ref");

      expect(await reader.readFile("readme.md")).toBe("# Hello");
    });
  });

  function setup(input?: { maxTotalBytes?: number; maxEntryBytes?: number }) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const logger = mock<ReturnType<CreateLogger>>();
    const namesBeforeRegistration = new Set(cacheRegistry.getStats().map(stats => stats.name));
    const service = new GitHubArchiveService(logger, input);
    const cacheName = cacheRegistry.getStats().find(stats => !namesBeforeRegistration.has(stats.name))!.name;
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    function gzippedResponse(tar: Uint8Array) {
      return new Response(new Uint8Array(gzipSync(tar)), {
        status: 200,
        headers: { "Content-Type": "application/gzip" }
      });
    }

    function archiveResponse(files: Record<string, string>) {
      return gzippedResponse(createTarBuffer(files));
    }

    function tarGzChunks(files: Record<string, string>, chunkSize = 64) {
      const buffer = gzipSync(createTarBuffer(files));
      const chunks: Uint8Array[] = [];
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        chunks.push(new Uint8Array(buffer.subarray(offset, offset + chunkSize)));
      }
      return chunks;
    }

    async function installArchive(files: Record<string, string>) {
      fetchSpy.mockResolvedValue(archiveResponse(files));
    }

    const cacheStats = () => cacheRegistry.getStats().find(stats => stats.name === cacheName);

    return { service, logger, installArchive, fetchSpy, archiveResponse, gzippedResponse, createTarBuffer, tarGzChunks, cacheStats };
  }

  function createTarBuffer(files: Record<string, string>): Buffer {
    const dirs = new Set<string>();
    for (const filePath of Object.keys(files)) {
      const parts = filePath.split("/");
      for (let i = 1; i < parts.length; i++) {
        dirs.add(parts.slice(0, i).join("/") + "/");
      }
    }

    const archiveEntries = [
      ...Array.from(dirs, path => new WriteEntry({ path, type: "Directory", mode: 0o755, mtime: new Date(0) })),
      ...Object.entries(files).map(([path, content]) => new WriteEntry({ path, mode: 0o644, mtime: new Date(0) }, content))
    ];

    return Buffer.concat([...createSync({}, archiveEntries)]);
  }
});
