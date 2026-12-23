import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ChainStateReader } from "@src/jobs/explorer-check/chain-state-reader.service";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RpcAbciQueryResult } from "@src/rpc/rpc-types";

const PATH = "/cosmos.bank.v1beta1.Query/AllBalances";

describe(ChainStateReader.name, () => {
  it("reads one answer at the asked height", async () => {
    const { reader, rpc, signal } = setup({ answers: ["answer"] });

    expect(await reader.read(PATH, "0a", { height: 77, signal })).toBe("answer");
    expect(rpc.abciQuery).toHaveBeenCalledWith(PATH, "0a", 77);
  });

  it("follows the pages of an answer to the last one", async () => {
    const { reader, rpc, signal } = setup({ answers: ["a,b", "c", "d"] });
    const decode = (value: string | null) => ({ items: value!.split(","), nextKey: value === "d" ? null : new Uint8Array([value!.length]) });

    const items = await reader.readAll(PATH, pageKey => `key:${pageKey.join()}`, decode, { height: 77, signal });

    expect(items).toEqual(["a", "b", "c", "d"]);
    expect(rpc.abciQuery.mock.calls.map(([, request]) => request)).toEqual(["key:", "key:3", "key:1"]);
  });

  it("asks again after a pause that grows, when every node failed", async () => {
    vi.useFakeTimers();
    const down = new Error("All RPC nodes failed");
    const { reader, logger, signal } = setup({ answers: [down, down, "answer"] });

    const answer = reader.read(PATH, "0a", { height: 77, signal });
    await vi.runAllTimersAsync();
    vi.useRealTimers();

    expect(await answer).toBe("answer");
    expect(logger.warn.mock.calls).toEqual([
      [{ event: "CHAIN_STATE_READ_RETRY", what: PATH, height: 77, attempt: 1, delayMs: 1_000, error: down }],
      [{ event: "CHAIN_STATE_READ_RETRY", what: PATH, height: 77, attempt: 2, delayMs: 2_000, error: down }]
    ]);
  });

  it("gives up after four attempts", async () => {
    vi.useFakeTimers();
    const { reader, rpc, signal } = setup({ answers: Array.from({ length: 9 }, () => new Error("All RPC nodes failed")) });

    const failure = expect(reader.read(PATH, "0a", { height: 77, signal })).rejects.toThrow("All RPC nodes failed");
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    await failure;

    expect(rpc.abciQuery).toHaveBeenCalledTimes(4);
  });

  it("asks nothing once the run is aborted", async () => {
    const { reader, rpc } = setup({ answers: ["answer"] });

    await expect(reader.read(PATH, "0a", { height: 77, signal: AbortSignal.abort(new Error("job timed out")) })).rejects.toThrow("job timed out");

    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  it("does not ask again when the run is aborted while a request fails", async () => {
    const controller = new AbortController();
    const { reader, rpc } = setup({ answers: [] });
    rpc.abciQuery.mockImplementation(async () => {
      controller.abort();
      throw new Error("All RPC nodes failed");
    });

    await expect(reader.read(PATH, "0a", { height: 77, signal: controller.signal })).rejects.toThrow("All RPC nodes failed");

    expect(rpc.abciQuery).toHaveBeenCalledTimes(1);
  });

  function setup(input: { answers: Array<string | Error> }) {
    const rpc = mock<RpcClientPool>();
    for (const answer of input.answers) {
      if (answer instanceof Error) rpc.abciQuery.mockRejectedValueOnce(answer);
      else rpc.abciQuery.mockResolvedValueOnce(mock<RpcAbciQueryResult["response"]>({ value: answer }));
    }
    const logger = mock<LoggerService>();
    return { reader: new ChainStateReader(rpc, logger), rpc, logger, signal: new AbortController().signal };
  }
});
