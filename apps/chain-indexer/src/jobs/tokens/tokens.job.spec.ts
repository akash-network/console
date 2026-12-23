import { fromHex, toBase64 } from "@cosmjs/encoding";
import { QueryDenomsMetadataRequest, QueryDenomsMetadataResponse } from "cosmjs-types/cosmos/bank/v1beta1/query";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { TokensJob } from "@src/jobs/tokens/tokens.job";
import type { Fetch } from "@src/providers/fetch.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import { denomOfPath } from "@src/services/tokens/token-denom";
import { TOKEN_PATHS_PATH } from "@src/services/tokens/token-paths-query";
import type { TokensRepository } from "@src/services/tokens/tokens.repository";

const HEIGHT = 30_074_277;
const NEXT_PAGE_KEY = new Uint8Array([9]);
const ATOM_PATH = "transfer/channel-17/uatom";
const ATOM = denomOfPath(ATOM_PATH);
const OSMO_PATH = "transfer/channel-9/uosmo";
const OSMO = denomOfPath(OSMO_PATH);

describe(TokensJob.name, () => {
  it("saves the path of every token over all pages, at one height", async () => {
    const { job, rpc, saved } = setup();

    await job.run(new AbortController().signal);

    expect([...saved().paths]).toEqual([
      [ATOM, ATOM_PATH],
      [OSMO, OSMO_PATH]
    ]);
    expect(rpc.abciQuery.mock.calls.map(([path, , height]) => [path, height])).toEqual([
      [TOKEN_PATHS_PATH, HEIGHT],
      [TOKEN_PATHS_PATH, HEIGHT]
    ]);
  });

  it("leaves out a path that is not the one the denom was made from", async () => {
    const { job, saved } = setup({ claimedPath: "transfer/channel-17/uakt" });

    await job.run(new AbortController().signal);

    expect([...saved().paths.keys()]).toEqual([OSMO]);
  });

  it("prices the tokens a market quotes and ACT at its fixed dollar", async () => {
    const { job, fetch, logger, saved } = setup({ quotes: { "akash-network": { usd: 0.35 }, cosmos: { usd: 0.95 }, osmosis: { usd: null } } });

    await job.run(new AbortController().signal);

    expect(saved().pricesUsd.get("uakt")).toBe(0.35);
    expect(saved().pricesUsd.get(ATOM)).toBe(0.95);
    expect(saved().pricesUsd.has(OSMO)).toBe(false);
    expect(saved().pricesUsd.get("uact")).toBe(1);
    expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/prices\.test\/simple\/price\?ids=akash-network,[^&]*cosmos[^&]*&vs_currencies=usd&precision=full$/);
    expect(logger.info).toHaveBeenCalledWith({ event: "TOKENS_WRITTEN", tokens: 5, priced: saved().pricesUsd.size });
  });

  it("asks for each coin once", async () => {
    const { job, fetch } = setup();

    await job.run(new AbortController().signal);

    const ids = new URL(String(fetch.mock.calls[0][0])).searchParams.get("ids")?.split(",") ?? [];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each([{ status: 429 }, { quotes: "broken" }])("saves the rest when the market does not answer properly (%j)", async input => {
    const { job, logger, saved } = setup(input);

    await job.run(new AbortController().signal);

    expect([...saved().pricesUsd]).toEqual([["uact", 1]]);
    expect(saved().paths.size).toBe(2);
    expect(logger.warn).toHaveBeenCalledWith({ event: "TOKEN_PRICES_UNAVAILABLE", error: expect.any(Error) });
  });

  it("asks no market when prices are turned off", async () => {
    const { job, fetch, saved } = setup({ coinId: null });

    await job.run(new AbortController().signal);

    expect(fetch).not.toHaveBeenCalled();
    expect([...saved().pricesUsd]).toEqual([["uact", 1]]);
  });

  it("tells when a replay kept it from counting", async () => {
    const { job, logger } = setup({ isReplaying: true });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "TOKENS_SKIPPED_DURING_REPLAY" });
  });

  it("stops without saving once the run is aborted", async () => {
    const { job, repository, logger } = setup({ status: 500 });
    const controller = new AbortController();
    controller.abort(new Error("timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("timed out");

    expect(repository.save).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  function setup(input: { claimedPath?: string; quotes?: unknown; status?: number; coinId?: string | null; isReplaying?: boolean } = {}) {
    const rpc = mock<RpcClientPool>();
    rpc.getTipHeight.mockResolvedValue(HEIGHT);
    rpc.abciQuery.mockImplementation(async (_path, dataHex) => {
      const isFirstPage = QueryDenomsMetadataRequest.decode(fromHex(dataHex)).pagination?.key.length === 0;
      const page = isFirstPage
        ? { metadatas: [{ base: ATOM, display: input.claimedPath ?? ATOM_PATH }], pagination: { nextKey: NEXT_PAGE_KEY } }
        : { metadatas: [{ base: OSMO, display: OSMO_PATH }] };
      return { value: toBase64(QueryDenomsMetadataResponse.encode(QueryDenomsMetadataResponse.fromPartial(page)).finish()) };
    });
    const repository = mock<TokensRepository>();
    repository.save.mockResolvedValue(input.isReplaying ? null : 5);
    const fetch = vi.fn<Fetch>(async () =>
      input.quotes === "broken" ? new Response("<html>") : new Response(JSON.stringify(input.quotes ?? {}), { status: input.status ?? 200 })
    );
    const config = mock<EnvConfig>({
      COINGECKO_API_URL: "https://prices.test",
      PRICE_COINGECKO_ID: input.coinId === undefined ? "akash-network" : input.coinId
    });
    const logger = mock<LoggerService>();

    return { job: new TokensJob(rpc, repository, fetch, config, logger), rpc, repository, fetch, logger, saved: () => repository.save.mock.calls[0][0] };
  }
});
