import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerGrantMessagesService } from "./chain-indexer-grant-messages.service";

type MessagesPage = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listMessages"]>>["data"];
type Message = MessagesPage["messages"][number];

const ADDRESS = "akash1ss0d2yw38r6e7ew8ndye9h7kg62sem36zak4d5";
const GRANT_TYPE = "/cosmos.authz.v1beta1.MsgGrant";
const HEIGHTS = { firstHeight: 100, lastHeight: 400_099 };

const SANDBOX_GRANT_AS_CHAIN_INDEXER_SERVES_IT = {
  granter: ADDRESS,
  grantee: "akash1jp8ld5vgy3ld2xn07qxcaldk8zarrdspnc8lhh",
  grant: {
    authorization: { type_url: "/akash.escrow.v1.DepositAuthorization", value: "CgkKBHVhY3QSATAQARoQCgR1YWN0EggyMDAwMDAwMA==" },
    expiration: "2036-11-01T23:15:57.522Z"
  }
};
const SANDBOX_GRANT_BYTES_IN_THE_LEGACY_DATABASE =
  "Cixha2FzaDFzczBkMnl3MzhyNmU3ZXc4bmR5ZTloN2tnNjJzZW0zNnphazRkNRIsYWthc2gxanA4bGQ1dmd5M2xkMnhuMDdxeGNhbGRrOHphcnJkc3BuYzhsaGgaWApICiUvYWthc2guZXNjcm93LnYxLkRlcG9zaXRBdXRob3JpemF0aW9uEh8KCQoEdWFjdBIBMBABGhAKBHVhY3QSCDIwMDAwMDAwEgwIrf/e7QcQgK30+AE=";

describe(ChainIndexerGrantMessagesService.name, () => {
  describe("findFirstHeightOf", () => {
    it("returns the block of the address's first transaction", async () => {
      const { service, api } = setup({ firstHeight: 60881 });

      expect(await service.findFirstHeightOf(ADDRESS)).toBe(60881);
      expect(api.v1.getAddressFirstTransaction).toHaveBeenCalledWith({ address: ADDRESS }, { signal: expect.any(AbortSignal) });
    });

    it("returns nothing for an address chain-indexer has no transaction of", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/addresses/{address}/first-transaction → 404") });

      expect(await service.findFirstHeightOf(ADDRESS)).toBeUndefined();
    });

    it("passes on any other failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/addresses/{address}/first-transaction → 500");
      const { service } = setup({ failure });
      await expect(service.findFirstHeightOf(ADDRESS)).rejects.toBe(failure);

      const notAResponse = Object.assign(new Error("socket hang up"), { status: 404 });
      const hungUp = setup({ failure: notAResponse });
      await expect(hungUp.service.findFirstHeightOf(ADDRESS)).rejects.toBe(notAResponse);
    });
  });

  describe("findBetweenHeights", () => {
    it("serves each grant with its block, its block time and the bytes the legacy database holds for it", async () => {
      const { service, api } = setup({
        pages: [
          { messages: [buildMessage({ height: 120, datetime: "2026-12-01T00:01:36.000Z", data: SANDBOX_GRANT_AS_CHAIN_INDEXER_SERVES_IT })], nextCursor: null }
        ]
      });

      const grants = await service.findBetweenHeights(HEIGHTS);

      expect(grants).toEqual([{ height: 120, grantedAt: new Date("2026-12-01T00:01:36.000Z"), data: expect.any(Uint8Array) }]);
      expect(Buffer.from(grants[0].data).toString("base64")).toBe(SANDBOX_GRANT_BYTES_IN_THE_LEGACY_DATABASE);
      expect(MsgGrant.decode(grants[0].data).granter).toBe(ADDRESS);
      expect(api.v1.listMessages).toHaveBeenCalledWith(
        { type: GRANT_TYPE, fromHeight: 100, toHeight: 400_099, limit: 1000, after: undefined },
        { signal: expect.any(AbortSignal) }
      );
    });

    it("reads every page, in order", async () => {
      const { service, api } = setup({
        pages: [
          { messages: [buildMessage({ height: 110 }), buildMessage({ height: 111 })], nextCursor: "111-0-0" },
          { messages: [buildMessage({ height: 112 })], nextCursor: "112-0-0" },
          { messages: [buildMessage({ height: 113 })], nextCursor: null }
        ]
      });

      const grants = await service.findBetweenHeights(HEIGHTS);

      expect(grants.map(grant => grant.height)).toEqual([110, 111, 112, 113]);
      expect(api.v1.listMessages.mock.calls.map(([query]) => query.after)).toEqual([undefined, "111-0-0", "112-0-0"]);
    });

    it("fails for a grant chain-indexer holds no body of, instead of leaving it out", async () => {
      const { service } = setup({ pages: [{ messages: [buildMessage({ height: 120, txIndex: 3, index: 1, data: null })], nextCursor: null }] });

      await expect(service.findBetweenHeights(HEIGHTS)).rejects.toThrow("chain-indexer holds no body for the grant at 120/3/1");
    });

    it("passes on a failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/messages → 500");
      const { service } = setup({ failure });

      await expect(service.findBetweenHeights(HEIGHTS)).rejects.toBe(failure);
    });
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ firstHeight: 1, pages: [{ messages: [], nextCursor: null }], timeoutMs: 1 });

    await service.findFirstHeightOf(ADDRESS);
    await service.findBetweenHeights(HEIGHTS);
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.getAddressFirstTransaction.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.v1.listMessages.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: { firstHeight?: number; pages?: MessagesPage[]; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.getAddressFirstTransaction.mockRejectedValue(input.failure);
      api.v1.listMessages.mockRejectedValue(input.failure);
    } else {
      const pages = input.pages ?? [{ messages: [], nextCursor: null }];
      api.v1.getAddressFirstTransaction.mockResolvedValue({ data: { height: input.firstHeight ?? 1 } });
      pages.slice(0, -1).forEach(page => api.v1.listMessages.mockResolvedValueOnce({ data: page }));
      api.v1.listMessages.mockResolvedValue({ data: pages[pages.length - 1] });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerGrantMessagesService(api, config), api };
  }

  function buildMessage(overrides: Partial<Message>): Message {
    return {
      height: 100,
      datetime: "2026-12-01T00:00:00.000Z",
      txIndex: 0,
      index: 0,
      type: GRANT_TYPE,
      data: SANDBOX_GRANT_AS_CHAIN_INDEXER_SERVES_IT,
      ...overrides
    };
  }
});
