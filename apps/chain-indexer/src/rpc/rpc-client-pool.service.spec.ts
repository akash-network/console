import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { envSchema } from "@src/config/env.config";
import type { LoggerService } from "@src/providers/logging.provider";
import { NoOtherRpcNodeError, RpcClientPool } from "@src/rpc/rpc-client-pool.service";

describe(RpcClientPool.name, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns the result payload from the first healthy node", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { sync_info: { latest_block_height: "42" } } }));

    const status = await pool.getStatus();

    expect(status.sync_info.latest_block_height).toBe("42");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://node-a/status");
  });

  it("fails over to the next node when the first one errors", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockRejectedValueOnce(new Error("connection refused"));
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { sync_info: { latest_block_height: "43" } } }));

    const status = await pool.getStatus();

    expect(status.sync_info.latest_block_height).toBe("43");
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://node-a/status", "http://node-b/status"]);
  });

  it("keeps a failed node on cooldown for subsequent requests", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockRejectedValueOnce(new Error("connection refused"));
    fetchMock.mockImplementation(async () => jsonResponse({ result: { sync_info: { latest_block_height: "44" } } }));

    await pool.getStatus();
    await pool.getStatus();

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://node-a/status", "http://node-b/status", "http://node-b/status"]);
  });

  it("benches a node twice as long each time it fails again in a row", async () => {
    const { pool, fetchMock } = setup({ cooldownMs: 30_000 });
    const start = Date.parse("2026-12-18T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    fetchMock.mockImplementation(async (url: string) => (url.startsWith("http://node-a") ? jsonResponse({}, 502) : statusResponse("47")));

    await pool.getStatus();
    vi.setSystemTime(start + 30_000);
    await pool.getStatus();
    vi.setSystemTime(start + 60_000);
    await pool.getStatus();
    vi.setSystemTime(start + 90_000);
    await pool.getStatus();

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      "http://node-a/status",
      "http://node-b/status",
      "http://node-a/status",
      "http://node-b/status",
      "http://node-b/status",
      "http://node-a/status",
      "http://node-b/status"
    ]);
  });

  it("caps the growing cooldown at 15 minutes", async () => {
    const { pool, fetchMock, logger } = setup({ cooldownMs: 300_000 });
    const start = Date.parse("2026-12-18T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    fetchMock.mockImplementation(async (url: string) => (url.startsWith("http://node-a") ? jsonResponse({}, 502) : statusResponse("48")));

    for (const elapsedMs of [0, 300_000, 900_000, 1_800_000]) {
      vi.setSystemTime(start + elapsedMs);
      await pool.getStatus();
    }

    expect(loggedCooldowns(logger)).toEqual([300_000, 600_000, 900_000, 900_000]);
  });

  it("keeps a configured cooldown that is longer than the cap", async () => {
    const { pool, fetchMock, logger } = setup({ cooldownMs: 1_200_000 });
    const start = Date.parse("2026-12-18T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    fetchMock.mockImplementation(async (url: string) => (url.startsWith("http://node-a") ? jsonResponse({}, 502) : statusResponse("49")));

    await pool.getStatus();
    vi.setSystemTime(start + 1_200_000);
    await pool.getStatus();

    expect(loggedCooldowns(logger)).toEqual([1_200_000, 1_200_000]);
  });

  it("starts the cooldown over once a benched node answers again", async () => {
    const { pool, fetchMock, logger } = setup({ cooldownMs: 30_000 });
    const start = Date.parse("2026-12-18T00:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({}, 502))
      .mockResolvedValueOnce(statusResponse("50"))
      .mockResolvedValueOnce(statusResponse("51"))
      .mockResolvedValueOnce(jsonResponse({}, 502))
      .mockImplementation(async () => statusResponse("52"));

    await pool.getStatus();
    vi.setSystemTime(start + 30_000);
    await pool.getStatus();
    await pool.getStatus();

    expect(loggedCooldowns(logger)).toEqual([30_000, 30_000]);
  });

  it("drops a trailing slash from a configured endpoint", async () => {
    const { pool, fetchMock } = setup({ endpoints: "http://node-a/" });
    fetchMock.mockImplementation(async () => statusResponse("53"));

    await pool.getStatus();

    expect(fetchMock.mock.calls[0][0]).toBe("http://node-a/status");
  });

  it("treats non-200 responses as node failures", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 502));
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { sync_info: { latest_block_height: "45" } } }));

    const status = await pool.getStatus();

    expect(status.sync_info.latest_block_height).toBe("45");
  });

  it("treats rpc error envelopes as node failures", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: -32603, message: "height not available" } }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { sync_info: { latest_block_height: "46" } } }));

    const status = await pool.getStatus();

    expect(status.sync_info.latest_block_height).toBe("46");
  });

  it("throws an aggregate error when every node fails", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockRejectedValue(new Error("connection refused"));

    await expect(pool.getStatus()).rejects.toThrow(AggregateError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses a dispatcher so the connect timeout follows RPC_TIMEOUT_MS", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { sync_info: { latest_block_height: "1" } } }));

    await pool.getStatus();

    expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ dispatcher: expect.any(Object) }));
  });

  it("parses the tip height from the status payload", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { sync_info: { latest_block_height: "1234" } } }));

    await expect(pool.getTipHeight()).resolves.toBe(1234);
  });

  it("requests block and block results with the height as a query parameter", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { height: "7" } }));

    await pool.getBlock(7);
    await pool.getBlockResults(7);

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://node-a/block?height=7", "http://node-a/block_results?height=7"]);
  });

  it("requests a genesis chunk by index", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { chunk: "2", total: "5", data: "eyJ9" } }));

    const chunk = await pool.getGenesisChunk(2);

    expect(chunk).toEqual({ chunk: "2", total: "5", data: "eyJ9" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://node-a/genesis_chunked?chunk=2");
  });

  it("runs an abci query with a quoted path, hex data and historical height", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { response: { code: 0, value: "AA==" } } }));

    const response = await pool.abciQuery("/cosmos.bank.v1beta1.Query/TotalSupply", "0a00", 100);

    expect(response.value).toBe("AA==");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://node-a/abci_query?path=%22%2Fcosmos.bank.v1beta1.Query%2FTotalSupply%22&data=0x0a00&height=100&prove=false"
    );
  });

  it("fails over to the next node when a node answers with a non-zero abci code", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { response: { code: 26, log: "height not available", value: null } } }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { response: { code: 0, value: "AA==" } } }));

    const response = await pool.abciQuery("/cosmos.bank.v1beta1.Query/AllBalances", "00", 999);

    expect(response.value).toBe("AA==");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain("http://node-a/");
    expect(fetchMock.mock.calls[1][0]).toContain("http://node-b/");
  });

  it("throws an aggregate error carrying the abci log when every node answers with a non-zero code", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { response: { code: 26, log: "height not available", value: null } } }));

    const error = await pool.abciQuery("/cosmos.bank.v1beta1.Query/AllBalances", "00", 999).catch(caught => caught);

    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors[0].message).toContain("height not available");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("looks up something on the chain by path, data and height", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { response: { code: 0, value: "AA==" } } }));

    expect(await pool.abciLookup("/cosmos.auth.v1beta1.Query/Account", "0a00", 100, 22)).toBe("AA==");
    expect(fetchMock.mock.calls[0][0]).toBe("http://node-a/abci_query?path=%22%2Fcosmos.auth.v1beta1.Query%2FAccount%22&data=0x0a00&height=100&prove=false");
  });

  it("takes the chain's word that something does not exist without blaming the node", async () => {
    const { pool, fetchMock, logger } = setup();
    fetchMock.mockImplementation(async () => jsonResponse({ result: { response: { code: 22, log: "key not found", value: "AA==" } } }));

    expect(await pool.abciLookup("/cosmos.auth.v1beta1.Query/Account", "00", 100, 22)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("fails a lookup over to the next node when a node answers with any other code", async () => {
    const { pool, fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { response: { code: 38, log: "failed to load state at height 100", value: null } } }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: { response: { code: 0, value: "AA==" } } }));

    expect(await pool.abciLookup("/cosmos.auth.v1beta1.Query/Account", "00", 100, 22)).toBe("AA==");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe("sourced requests", () => {
    it("names the node that served a block by its host", async () => {
      const { pool, fetchMock } = setup({ endpoints: "https://rpc.example.com:8443/secret-token/,http://node-b" });
      fetchMock.mockImplementation(async () => jsonResponse({ result: { block_id: { hash: "AA" } } }));

      const sourced = await pool.getSourcedBlock(7);

      expect(sourced).toEqual({ result: { block_id: { hash: "AA" } }, node: "rpc.example.com:8443" });
      expect(fetchMock.mock.calls[0][0]).toBe("https://rpc.example.com:8443/secret-token/block?height=7");
    });

    it("asks a node other than the excluded one for the block and its results", async () => {
      const { pool, fetchMock } = setup();
      fetchMock.mockImplementation(async () => jsonResponse({ result: { height: "7" } }));

      const sourced = await pool.getSourcedBlock(7, { excludeNode: "node-a" });
      await pool.getBlockResults(7, { excludeNode: "node-a" });

      expect(sourced.node).toBe("node-b");
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://node-b/block?height=7", "http://node-b/block_results?height=7"]);
    });

    it("falls back to a benched node rather than the excluded one", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-b,http://node-a" });
      fetchMock.mockImplementation(async (url: string) => (url.startsWith("http://node-b") ? jsonResponse({}, 502) : statusResponse("50")));
      await pool.getStatus();
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () => jsonResponse({ result: { height: "7" } }));

      const sourced = await pool.getSourcedBlock(7, { excludeNode: "node-a" });

      expect(sourced.node).toBe("node-b");
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://node-b/block?height=7"]);
    });

    it("refuses with a dedicated error when the excluded node is the only one", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-a" });

      const refusal = pool.getSourcedBlock(7, { excludeNode: "node-a" });

      await expect(refusal).rejects.toBeInstanceOf(NoOtherRpcNodeError);
      await expect(refusal).rejects.toThrow("No RPC node other than node-a is configured for /block?height=7");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("tells apart two endpoints on the same host so excluding one keeps the other", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://shared/a,http://shared/b,http://node-c" });
      fetchMock.mockImplementation(async () => jsonResponse({ result: { height: "7" } }));

      const first = await pool.getSourcedBlock(7);
      const second = await pool.getSourcedBlock(7, { excludeNode: first.node });

      expect(first.node).toBe("shared#0");
      expect(second.node).toBe("shared#1");
      expect(fetchMock.mock.calls.map(call => call[0])).toEqual(["http://shared/a/block?height=7", "http://shared/b/block?height=7"]);
    });

    it.each(["node-a:26657", "not a url"])("names an endpoint %s that has no host by its position", async endpoint => {
      const { pool, fetchMock } = setup({ endpoints: `http://node-b,${endpoint}` });
      fetchMock.mockImplementation(async () => jsonResponse({ result: { height: "7" } }));

      const sourced = await pool.getSourcedBlock(7, { excludeNode: "node-b" });

      expect(sourced.node).toBe("node-1");
    });
  });

  describe("when a node does not have the tip height yet", () => {
    it.each([
      "height 100 must be less than or equal to the current blockchain height 99",
      "could not find results for height #100",
      "height 100 is not available",
      "cannot query with height in the future; please provide a valid height"
    ])("waits and asks the same node again when it answers %s", async message => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse(message))
        .mockImplementation(async () => jsonResponse({ result: { height: "100" } }));
      await pool.getTipHeight();

      const block = await pool.getBlock(100);

      expect(block).toEqual({ height: "100" });
      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/status", "http://node-a/block?height=100", "http://node-a/block?height=100"]);
      expect(logger.debug).toHaveBeenCalledWith({ event: "RPC_HEIGHT_NOT_YET_AVAILABLE", node: "node-a", path: "/block?height=100", waitMs: 1 });
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("waits out the race for block results too", async () => {
      const { pool, fetchMock } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse("could not find results for height #100"))
        .mockImplementation(async () => jsonResponse({ result: { height: "100" } }));
      await pool.getTipHeight();

      await pool.getBlockResults(100);

      expect(requestedUrls(fetchMock).slice(1)).toEqual(["http://node-a/block_results?height=100", "http://node-a/block_results?height=100"]);
    });

    it("waits out the race for an abci query at the tip", async () => {
      const { pool, fetchMock } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(jsonResponse({ result: { response: { code: 26, log: "height 100 is not available" } } }))
        .mockImplementation(async () => jsonResponse({ result: { response: { code: 0, value: "AA==" } } }));
      await pool.getTipHeight();

      await pool.abciQuery("/cosmos.bank.v1beta1.Query/AllBalances", "00", 100);

      expect(
        requestedUrls(fetchMock)
          .slice(1)
          .map(url => new URL(url).host)
      ).toEqual(["node-a", "node-a"]);
    });

    it("moves on to the next node without benching the first once its waits run out", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/status")) {
          return statusResponse("100");
        }
        return url.startsWith("http://node-a")
          ? rpcErrorResponse("height 100 must be less than or equal to the current blockchain height 99")
          : jsonResponse({ result: { height: "100" } });
      });
      await pool.getTipHeight();

      const sourced = await pool.getSourcedBlock(100);
      await pool.getStatus();

      expect(sourced.node).toBe("node-b");
      expect(requestedUrls(fetchMock)).toEqual([
        "http://node-a/status",
        ...Array(4).fill("http://node-a/block?height=100"),
        "http://node-b/block?height=100",
        "http://node-a/status"
      ]);
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "RPC_NODE_BEHIND_TIP", node: "node-a", knownTipHeight: 100 }));
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("benches a node still behind the tip after three requests in a row", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/status")) {
          return statusResponse("100");
        }
        return url.startsWith("http://node-a")
          ? rpcErrorResponse("height 100 must be less than or equal to the current blockchain height 99")
          : jsonResponse({ result: { height: "100" } });
      });
      await pool.getTipHeight();

      for (let request = 0; request < 3; request++) {
        await pool.getSourcedBlock(100);
      }
      fetchMock.mockClear();
      await pool.getStatus();

      expect(requestedUrls(fetchMock)).toEqual(["http://node-b/status"]);
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("starts counting again once a node behind the tip answers", async () => {
      const { pool, fetchMock, logger } = setup();
      let nodeAAnswers = false;
      fetchMock.mockImplementation(async (url: string) => {
        if (url.endsWith("/status")) {
          return statusResponse("100");
        }
        return url.startsWith("http://node-a") && !nodeAAnswers
          ? rpcErrorResponse("height 100 must be less than or equal to the current blockchain height 99")
          : jsonResponse({ result: { height: "100" } });
      });
      await pool.getTipHeight();

      await pool.getSourcedBlock(100);
      await pool.getSourcedBlock(100);
      nodeAAnswers = true;
      await pool.getTipHeight();
      nodeAAnswers = false;
      await pool.getSourcedBlock(100);
      await pool.getSourcedBlock(100);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it.each([98, 102])("treats height %i, two blocks from the known tip, as the race", async height => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse(`height ${height} is not available`))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();

      await pool.getBlock(height);

      expect(requestedUrls(fetchMock)[2]).toBe(`http://node-a/block?height=${height}`);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it.each([97, 103])("benches the node for height %i, three blocks from the known tip", async height => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse(`height ${height} is not available, lowest height is 500`))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();

      await pool.getBlock(height);

      expect(requestedUrls(fetchMock)[2]).toBe(`http://node-b/block?height=${height}`);
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("benches the node when no tip has been read yet", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(rpcErrorResponse("height 100 must be less than or equal to the current blockchain height 99"))
        .mockImplementation(async () => jsonResponse({ result: {} }));

      await pool.getBlock(100);

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/block?height=100", "http://node-b/block?height=100"]);
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("benches the node for a request that names no height", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse("genesis chunk is not available"))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();

      await pool.getGenesisChunk(0);

      expect(requestedUrls(fetchMock)[2]).toBe("http://node-b/genesis_chunked?chunk=0");
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("benches the node for a height near zero before any tip is known", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock.mockResolvedValueOnce(rpcErrorResponse("height 1 is not available")).mockImplementation(async () => jsonResponse({ result: {} }));

      await pool.getBlock(1);

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/block?height=1", "http://node-b/block?height=1"]);
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("benches the node for any other error at the tip", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(rpcErrorResponse("database is locked"))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();

      await pool.getBlock(100);

      expect(requestedUrls(fetchMock)[2]).toBe("http://node-b/block?height=100");
      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
    });

    it("keeps the highest tip it has seen when a lagging node reports a lower one", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(statusResponse("90"))
        .mockResolvedValueOnce(rpcErrorResponse("could not find results for height #100"))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();
      await pool.getTipHeight();

      await pool.getBlockResults(100);

      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("ignores a status whose height does not parse", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(statusResponse("100"))
        .mockResolvedValueOnce(statusResponse("not-a-number"))
        .mockResolvedValueOnce(rpcErrorResponse("could not find results for height #100"))
        .mockImplementation(async () => jsonResponse({ result: {} }));
      await pool.getTipHeight();
      await pool.getStatus();

      await pool.getBlockResults(100);

      expect(logger.warn).not.toHaveBeenCalled();
    });
  });

  describe("node preference", () => {
    it("tries every node once, then sends traffic to the fastest", async () => {
      const { pool, fetchMock } = setup();
      fetchMock.mockImplementation(async (url: string) => answerAfter(url.startsWith("http://node-a") ? 500 : 100, statusResponse("1")));

      for (let request = 0; request < 4; request++) {
        await pool.getStatus();
      }

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/status", "http://node-b/status", "http://node-b/status", "http://node-b/status"]);
    });

    it("smooths one slow answer instead of switching nodes at once", async () => {
      const { pool, fetchMock } = setup();
      const latencies = [100, 300, 600];
      fetchMock.mockImplementation(async () => answerAfter(latencies.shift() ?? 0, statusResponse("1")));

      for (let request = 0; request < 4; request++) {
        await pool.getStatus();
      }

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/status", "http://node-b/status", "http://node-a/status", "http://node-a/status"]);
    });

    it("moves off a node once one answer is slow enough to lift its average past the next node", async () => {
      const { pool, fetchMock } = setup();
      const latencies = [100, 300, 1_000];
      fetchMock.mockImplementation(async () => answerAfter(latencies.shift() ?? 0, statusResponse("1")));

      for (let request = 0; request < 4; request++) {
        await pool.getStatus();
      }

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/status", "http://node-b/status", "http://node-a/status", "http://node-b/status"]);
    });

    it("sends concurrent requests to unmeasured nodes to the least busy one", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-a,http://node-b,http://node-c" });
      fetchMock.mockImplementation(async () => statusResponse("1"));

      await Promise.all([pool.getStatus(), pool.getStatus(), pool.getStatus()]);

      expect(requestedUrls(fetchMock)).toEqual(["http://node-a/status", "http://node-b/status", "http://node-c/status"]);
    });

    it("spreads concurrent requests once the fastest node is busy enough to be slower", async () => {
      const { pool, fetchMock } = setup();
      const latencies = [100, 150];
      fetchMock.mockImplementation(async () => answerAfter(latencies.shift() ?? 0, statusResponse("1")));
      await pool.getStatus();
      await pool.getStatus();

      await Promise.all([pool.getStatus(), pool.getStatus()]);

      expect(requestedUrls(fetchMock).slice(2)).toEqual(["http://node-a/status", "http://node-b/status"]);
    });

    it("leaves the latency alone when a node's answer fails validation", async () => {
      const { pool, fetchMock } = setup();
      fetchMock
        .mockImplementationOnce(async () => answerAfter(100, jsonResponse({ result: { response: { code: 0 } } })))
        .mockImplementationOnce(async () => answerAfter(10, jsonResponse({ result: { response: { code: 0 } } })))
        .mockImplementationOnce(async () => answerAfter(1, jsonResponse({ result: { response: { code: 5, log: "boom" } } })))
        .mockImplementation(async () => jsonResponse({ result: { response: { code: 0 } } }));
      await pool.abciQuery("/q", "00", 5);
      await pool.abciQuery("/q", "00", 5);

      await pool.abciQuery("/q", "00", 5);

      expect(requestedUrls(fetchMock).map(url => new URL(url).host)).toEqual(["node-a", "node-b", "node-b", "node-a"]);
    });
  });

  describe("when a node throttles", () => {
    it.each([429, 503])("benches the node for the Retry-After seconds of a %i without counting a failure", async status => {
      const { pool, fetchMock, logger } = setup({ cooldownMs: 30_000 });
      fetchMock
        .mockResolvedValueOnce(jsonResponse({}, status, { "Retry-After": "120" }))
        .mockResolvedValueOnce(statusResponse("1"))
        .mockResolvedValueOnce(statusResponse("1"))
        .mockResolvedValueOnce(jsonResponse({}, 502))
        .mockImplementation(async () => statusResponse("1"));

      await pool.getStatus();
      vi.setSystemTime(Date.now() + 119_999);
      await pool.getStatus();
      vi.setSystemTime(Date.now() + 1);
      await pool.getStatus();
      await pool.getStatus();

      expect(requestedUrls(fetchMock).map(url => new URL(url).host)).toEqual(["node-a", "node-b", "node-b", "node-a", "node-b", "node-b"]);
      expect(logger.warn).toHaveBeenCalledWith({ event: "RPC_NODE_THROTTLED", node: "node-a", path: "/status", status, cooldownMs: 120_000 });
      expect(loggedCooldowns(logger)).toEqual([120_000, 30_000]);
    });

    it("reads a Retry-After given as a date", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(jsonResponse({}, 429, { "Retry-After": new Date(Date.now() + 45_000).toUTCString() }))
        .mockImplementation(async () => statusResponse("1"));

      await pool.getStatus();

      expect(loggedCooldowns(logger)).toEqual([45_000]);
    });

    it("benches for no time when the Retry-After date has passed", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock
        .mockResolvedValueOnce(jsonResponse({}, 429, { "Retry-After": new Date(Date.now() - 45_000).toUTCString() }))
        .mockImplementation(async () => statusResponse("1"));

      await pool.getStatus();
      await pool.getStatus();

      expect(loggedCooldowns(logger)).toEqual([0]);
      expect(requestedUrls(fetchMock).map(url => new URL(url).host)).toEqual(["node-a", "node-b", "node-a"]);
    });

    it("caps a long Retry-After at 15 minutes", async () => {
      const { pool, fetchMock, logger } = setup();
      fetchMock.mockResolvedValueOnce(jsonResponse({}, 503, { "Retry-After": "86400" })).mockImplementation(async () => statusResponse("1"));

      await pool.getStatus();

      expect(loggedCooldowns(logger)).toEqual([900_000]);
    });

    it.each([
      { status: 429, headers: {} },
      { status: 503, headers: { "Retry-After": "soon" } },
      { status: 503, headers: { "Retry-After": "120abc" } },
      { status: 503, headers: { "Retry-After": "abc120" } },
      { status: 500, headers: { "Retry-After": "120" } }
    ])("treats a $status with headers $headers as a plain failure", async ({ status, headers }) => {
      const { pool, fetchMock, logger } = setup({ cooldownMs: 30_000 });
      fetchMock.mockResolvedValueOnce(jsonResponse({}, status, headers)).mockImplementation(async () => statusResponse("1"));

      await pool.getStatus();

      expect(warnedEvents(logger)).toEqual(["RPC_NODE_FAILED"]);
      expect(loggedCooldowns(logger)).toEqual([30_000]);
    });
  });

  describe("error details", () => {
    it.each([
      { body: rpcErrorResponse("height 5 is not available"), detail: "RPC responded with status 500: height 5 is not available" },
      { body: jsonResponse({ error: { message: "Internal error" } }, 500), detail: "RPC responded with status 500: Internal error" },
      { body: new Response("<html>bad gateway</html>", { status: 502 }), detail: "RPC responded with status 502: <html>bad gateway</html>" },
      { body: jsonResponse({ error: "flat" }, 502), detail: 'RPC responded with status 502: {"error":"flat"}' },
      { body: new Response(null, { status: 504 }), detail: "RPC responded with status 504" }
    ])("reports $detail", async ({ body, detail }) => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-a" });
      fetchMock.mockImplementation(async () => body);

      const error = await pool.getStatus().catch(caught => caught);

      expect(error.errors[0].message).toBe(detail);
    });

    it("keeps only the first 300 characters of a long body", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-a" });
      fetchMock.mockImplementation(async () => new Response("x".repeat(1_000), { status: 502 }));

      const error = await pool.getStatus().catch(caught => caught);

      expect(error.errors[0].message).toBe(`RPC responded with status 502: ${"x".repeat(300)}`);
    });

    it("reports the status alone when the body cannot be read", async () => {
      const { pool, fetchMock } = setup({ endpoints: "http://node-a" });
      const response = new Response("ignored", { status: 502 });
      vi.spyOn(response, "text").mockRejectedValue(new Error("socket hang up"));
      fetchMock.mockImplementation(async () => response);

      const error = await pool.getStatus().catch(caught => caught);

      expect(error.errors[0].message).toBe("RPC responded with status 502");
    });
  });

  function setup(input: { cooldownMs?: number; endpoints?: string } = {}) {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-18T00:00:00Z") });

    const config = envSchema.parse({
      POSTGRES_DB_URI: "postgres://unit:unit@localhost:5432/unit",
      RPC_NODE_ENDPOINTS: input.endpoints ?? "http://node-a,http://node-b",
      RPC_TIMEOUT_MS: 500,
      RPC_TIP_RACE_RETRY_MS: 1,
      ...(input.cooldownMs !== undefined ? { RPC_NODE_COOLDOWN_MS: input.cooldownMs } : {})
    });
    const logger = mock<LoggerService>();
    const pool = new RpcClientPool(config, logger);
    return { pool, fetchMock, logger };
  }

  function statusResponse(height: string) {
    return jsonResponse({ result: { sync_info: { latest_block_height: height } } });
  }

  function loggedCooldowns(logger: LoggerService) {
    return vi.mocked(logger.warn).mock.calls.map(([entry]) => (entry as { cooldownMs: number }).cooldownMs);
  }

  function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(payload), { status, headers });
  }

  function rpcErrorResponse(data: string, status = 500, headers: Record<string, string> = {}) {
    return jsonResponse({ jsonrpc: "2.0", id: -1, error: { code: -32603, message: "Internal error", data } }, status, headers);
  }

  function requestedUrls(fetchMock: ReturnType<typeof vi.fn>) {
    return fetchMock.mock.calls.map(call => call[0]);
  }

  function warnedEvents(logger: LoggerService) {
    return vi.mocked(logger.warn).mock.calls.map(([entry]) => (entry as { event: string }).event);
  }

  function answerAfter(latencyMs: number, response: Response) {
    vi.setSystemTime(Date.now() + latencyMs);
    return response;
  }
});
