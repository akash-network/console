import type { LoggerService } from "@akashnetwork/logging";
import { ApiError } from "@akashnetwork/openapi-sdk";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { isHttpError } from "http-errors";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock, mockDeep } from "vitest-mock-extended";

import { AuthService } from "@src/auth/services/auth.service";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { createExplorerReadsRouter } from "./explorer-reads.router";

const NO_PROPOSALS = {
  data: { proposals: [], statusCounts: { deposit_period: 0, voting_period: 0, passed: 0, rejected: 0, failed: 0, deposit_not_met: 0 }, nextCursor: null }
};

describe(createExplorerReadsRouter.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers a list with what the indexer returned", async () => {
    const { router, api } = setup();
    api.v1.listProposals.mockResolvedValue(NO_PROPOSALS);

    const response = await router.request("/explorer/v1/proposals?status=passed&limit=5");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(NO_PROPOSALS);
    expect(api.v1.listProposals).toHaveBeenCalledWith({ status: "passed", limit: "5" }, { signal: expect.any(AbortSignal) });
  });

  it("passes the ids of the path along and lets no query parameter replace them", async () => {
    const { router, api } = setup();
    api.v1.listProposalVotes.mockResolvedValue({ data: { votes: [], nextCursor: null } });

    await router.request("/explorer/v1/proposals/354/votes?limit=10&id=1");

    expect(api.v1.listProposalVotes).toHaveBeenCalledWith({ id: "354", limit: "10" }, expect.anything());
  });

  it("lets browsers and the CDN reuse an answer for a few seconds", async () => {
    const { router, api } = setup();
    api.v1.listProposals.mockResolvedValue(NO_PROPOSALS);

    const response = await router.request("/explorer/v1/proposals");

    expect(response.headers.get("cache-control")).toBe("public, max-age=5, stale-while-revalidate=30");
  });

  it.each([
    [400, { message: "Invalid cursor" }],
    [404, { message: "Proposal not found" }]
  ])("passes a %i from the indexer on without logging a failure", async (status, body) => {
    const { router, api, logger } = setup();
    api.v1.getProposal.mockRejectedValue(new ApiError(status, body, "refused"));

    const response = await router.request("/explorer/v1/proposals/999");

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(body);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ["the indexer fails", new ApiError(500, { message: "relation does not exist" }, "failed")],
    ["the indexer cannot be reached", new TypeError("fetch failed")]
  ])("answers 502 without the indexer's reason when %s", async (_, error) => {
    const { router, api, logger } = setup();
    api.v1.getProposal.mockRejectedValue(error);

    const response = await router.request("/explorer/v1/proposals/354");

    expect(response.status).toBe(502);
    expect(await response.text()).toBe("Explorer data could not be loaded");
    expect(logger.error).toHaveBeenCalledWith({ event: "EXPLORER_READ_FAILED", read: "getProposal", error });
  });

  it("answers 503 where no indexer is configured", async () => {
    const { router, api } = setup({ config: { CHAIN_INDEXER_API_BASE_URL: undefined } });

    const response = await router.request("/explorer/v1/proposals");

    expect(response.status).toBe(503);
    expect(api.v1.listProposals).not.toHaveBeenCalled();
  });

  it.each(["/explorer/v1/status", "/explorer/v1/provider-lease-revenues", "/explorer/v1/proposals/354/votes/1"])(
    "does not serve %s, which the explorer does not read",
    async path => {
      const { router } = setup();

      expect((await router.request(path)).status).toBe(404);
    }
  );

  it("only answers reads", async () => {
    const { router } = setup();

    expect((await router.request("/explorer/v1/proposals", { method: "POST" })).status).toBe(404);
  });

  function setup(input?: { config?: Partial<ChainIndexerConfig> }) {
    vi.spyOn(container, "resolve").mockImplementation(token => (token === AuthService ? mock<AuthService>({ safeCurrentUser: undefined }) : undefined));
    const api = mockDeep<ChainIndexerApiClient>();
    const logger = mock<LoggerService>();
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "http://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000,
      CHAIN_DB_SOURCE: undefined,
      ...input?.config
    };
    const router = createExplorerReadsRouter(() => ({ api, config, logger }));
    router.onError((error, c) => c.text(error.message, isHttpError(error) ? (error.status as ContentfulStatusCode) : 500));

    return { router, api, logger };
  }
});
