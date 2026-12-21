import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import { replayAllowance } from "@src/billing/lib/deployment-allowance-replay/deployment-allowance-replay";
import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerGrantChangesService } from "./chain-indexer-grant-changes.service";

type GrantChange = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listGrantChanges"]>>["data"][number];
type Transaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getTransaction"]>>["data"];
type Block = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listBlocks"]>>["data"][number];

const HASH = "AB".repeat(32);
const GRANTER = "akash1ss0d2yw38r6e7ew8ndye9h7kg62sem36zak4d5";
const GRANTEE = "akash1jp8ld5vgy3ld2xn07qxcaldk8zarrdspnc8lhh";
const DEPOSIT = "/akash.escrow.v1.MsgAccountDeposit";
const QUERY = { granter: GRANTER, grantee: GRANTEE, msgTypeUrl: DEPOSIT, afterHeight: 100, before: { height: 130, txIndex: 2 } };

const SANDBOX_GRANT_AS_CHAIN_INDEXER_SERVES_IT = {
  granter: GRANTER,
  grantee: GRANTEE,
  grant: {
    authorization: { type_url: "/akash.escrow.v1.DepositAuthorization", value: "CgkKBHVhY3QSATAQARoQCgR1YWN0EggyMDAwMDAwMA==" },
    expiration: "2036-11-01T23:15:57.522Z"
  }
};
const SANDBOX_GRANT_BYTES_IN_THE_LEGACY_DATABASE =
  "Cixha2FzaDFzczBkMnl3MzhyNmU3ZXc4bmR5ZTloN2tnNjJzZW0zNnphazRkNRIsYWthc2gxanA4bGQ1dmd5M2xkMnhuMDdxeGNhbGRrOHphcnJkc3BuYzhsaGgaWApICiUvYWthc2guZXNjcm93LnYxLkRlcG9zaXRBdXRob3JpemF0aW9uEh8KCQoEdWFjdBIBMBABGhAKBHVhY3QSCDIwMDAwMDAwEgwIrf/e7QcQgK30+AE=";

describe(ChainIndexerGrantChangesService.name, () => {
  describe("findTx", () => {
    it("returns where the transaction sits and whether it succeeded", async () => {
      const { service, api } = setup({ transaction: { height: 130, index: 2, code: 0 } });
      expect(await service.findTx(HASH)).toEqual({ height: 130, txIndex: 2, isSucceeded: true });
      expect(api.v1.getTransaction).toHaveBeenCalledWith({ hash: HASH }, { signal: expect.any(AbortSignal) });

      const failed = setup({ transaction: { height: 131, index: 0, code: 5 } });
      expect(await failed.service.findTx(HASH)).toEqual({ height: 131, txIndex: 0, isSucceeded: false });
    });

    it("returns nothing for a transaction chain-indexer has not indexed", async () => {
      const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/transactions/{hash} → 404") });

      expect(await service.findTx(HASH)).toBeUndefined();
    });

    it("returns nothing for anything that is not a transaction hash, without asking", async () => {
      const { service, api } = setup({});

      expect(await service.findTx("not-a-hash")).toBeUndefined();
      expect(await service.findTx(`${HASH}AB`)).toBeUndefined();
      expect(await service.findTx(`x${HASH}`)).toBeUndefined();
      expect(api.v1.getTransaction).not.toHaveBeenCalled();
    });

    it("passes on any other failure so the caller can fall back", async () => {
      const failure = new ApiError(500, {}, "GET /v1/transactions/{hash} → 500");
      const { service } = setup({ failure });
      await expect(service.findTx(HASH)).rejects.toBe(failure);

      const notAResponse = Object.assign(new Error("socket hang up"), { status: 404 });
      const hungUp = setup({ failure: notAResponse });
      await expect(hungUp.service.findTx(HASH)).rejects.toBe(notAResponse);
    });
  });

  describe("findChanges", () => {
    it("asks for the grant's changes between the block and the transaction", async () => {
      const { service, api } = setup({ changes: [] });

      expect(await service.findChanges(QUERY)).toEqual([]);
      expect(api.v1.listGrantChanges).toHaveBeenCalledWith(
        { granter: GRANTER, grantee: GRANTEE, msgTypeUrl: DEPOSIT, afterHeight: 100, beforeHeight: 130, beforeTxIndex: 2 },
        { signal: expect.any(AbortSignal) }
      );
    });

    it("serves a message that drew on the grant with the granter's coins and no bytes", async () => {
      const { service } = setup({
        changes: [{ height: 120, txIndex: 1, msgIndex: 3, type: DEPOSIT, data: { signer: GRANTEE }, spentByGranter: ["500uact"], receivedByGranter: ["7uact"] }]
      });

      expect(await service.findChanges(QUERY)).toEqual([
        { height: 120, txIndex: 1, msgIndex: 3, type: DEPOSIT, data: new Uint8Array(), spentByGranter: ["500uact"], receivedByGranter: ["7uact"] }
      ]);
    });

    it("encodes a grant back into the bytes the legacy database holds for it", async () => {
      const { service } = setup({
        changes: [
          {
            height: 110,
            txIndex: 0,
            msgIndex: 0,
            type: "/cosmos.authz.v1beta1.MsgGrant",
            data: SANDBOX_GRANT_AS_CHAIN_INDEXER_SERVES_IT,
            spentByGranter: [],
            receivedByGranter: []
          }
        ]
      });

      const changes = await service.findChanges(QUERY);

      expect(Buffer.from(changes[0].data).toString("base64")).toBe(SANDBOX_GRANT_BYTES_IN_THE_LEGACY_DATABASE);
      expect(replayAllowance(5, changes, "uact")).toBe(20_000_000);
    });

    it("passes on a failure so the caller can fall back", async () => {
      const failure = new ApiError(409, {}, "GET /v1/grants/{granter}/{grantee}/changes → 409");
      const { service } = setup({ failure });

      await expect(service.findChanges(QUERY)).rejects.toBe(failure);
    });
  });

  describe("findTipTime", () => {
    it("returns the time of chain-indexer's newest block", async () => {
      const { service, api } = setup({ newestBlockDatetime: "2026-12-01T00:09:54.000Z" });

      expect(await service.findTipTime()).toEqual(new Date("2026-12-01T00:09:54.000Z"));
      expect(api.v1.listBlocks).toHaveBeenCalledWith({ limit: 1 }, { signal: expect.any(AbortSignal) });
    });

    it("returns nothing while chain-indexer has no block", async () => {
      const { service } = setup({});

      expect(await service.findTipTime()).toBeUndefined();
    });
  });

  it("aborts a request once the configured timeout elapses", async () => {
    const { service, api } = setup({ changes: [], transaction: { height: 1, index: 0, code: 0 }, timeoutMs: 1 });

    await service.findTx(HASH);
    await service.findChanges(QUERY);
    await service.findTipTime();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(api.v1.getTransaction.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.v1.listGrantChanges.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(api.v1.listBlocks.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  function setup(input: {
    transaction?: Pick<Transaction, "height" | "index" | "code">;
    changes?: GrantChange[];
    newestBlockDatetime?: string;
    failure?: Error;
    timeoutMs?: number;
  }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.getTransaction.mockRejectedValue(input.failure);
      api.v1.listGrantChanges.mockRejectedValue(input.failure);
    } else {
      api.v1.getTransaction.mockResolvedValue({ data: mockDeep<Transaction>(input.transaction ?? { height: 1, index: 0, code: 0 }) });
      api.v1.listGrantChanges.mockResolvedValue({ data: input.changes ?? [] });
    }
    api.v1.listBlocks.mockResolvedValue({
      data: input.newestBlockDatetime ? [mockDeep<Block>({ height: 16, datetime: input.newestBlockDatetime })] : []
    });
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerGrantChangesService(api, config), api };
  }
});
