import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerDeploymentMessagesService, MAX_DEPLOYMENT_MESSAGE_PAGES } from "./chain-indexer-deployment-messages.service";

type Page = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listDeploymentMessages"]>>["data"];
type DeploymentMessage = Page["messages"][number];

describe(ChainIndexerDeploymentMessagesService.name, () => {
  it("serves the legacy shape, with each message's block time as a date", async () => {
    const { service, api } = setup({
      pages: [
        {
          messages: [
            buildMessage({ height: 16, datetime: "2026-09-25T21:44:19.314Z", txHash: "AB12", type: "/akash.deployment.v1beta4.MsgCloseDeployment" }),
            buildMessage({ height: 10, datetime: "2026-09-25T21:40:00.000Z", txHash: "CD34", type: "/akash.deployment.v1beta4.MsgCreateDeployment" })
          ],
          nextCursor: null
        }
      ]
    });

    const messages = await service.getDeploymentRelatedMessages("akash1owner", "42");

    expect(messages).toEqual([
      { txHash: "AB12", date: new Date("2026-09-25T21:44:19.314Z"), type: "/akash.deployment.v1beta4.MsgCloseDeployment" },
      { txHash: "CD34", date: new Date("2026-09-25T21:40:00.000Z"), type: "/akash.deployment.v1beta4.MsgCreateDeployment" }
    ]);
    expect(api.v1.listDeploymentMessages).toHaveBeenCalledTimes(1);
    expect(api.v1.listDeploymentMessages).toHaveBeenCalledWith(
      { owner: "akash1owner", dseq: "42", limit: 100, before: undefined },
      { signal: expect.any(AbortSignal) }
    );
  });

  it("follows the cursor of each page and serves every page newest first", async () => {
    const { service, api } = setup({
      pages: [
        { messages: [buildMessage({ height: 30, txHash: "C" })], nextCursor: "30-0-0" },
        { messages: [], nextCursor: "20-0-0" },
        { messages: [buildMessage({ height: 10, txHash: "A" })], nextCursor: null }
      ]
    });

    const messages = await service.getDeploymentRelatedMessages("akash1owner", "42");

    expect(messages?.map(message => message.txHash)).toEqual(["C", "A"]);
    expect(api.v1.listDeploymentMessages.mock.calls.map(([query]) => query.before)).toEqual([undefined, "30-0-0", "20-0-0"]);
  });

  it("stops after the newest pages of a deployment with a longer history", async () => {
    const { service, api } = setup({
      pages: Array.from({ length: MAX_DEPLOYMENT_MESSAGE_PAGES + 2 }, (_, page) => ({
        messages: [buildMessage({ height: 1_000 - page, txHash: `${page}` })],
        nextCursor: `${1_000 - page}-0-0`
      }))
    });

    const messages = await service.getDeploymentRelatedMessages("akash1owner", "42");

    expect(MAX_DEPLOYMENT_MESSAGE_PAGES).toBe(10);
    expect(messages).toHaveLength(MAX_DEPLOYMENT_MESSAGE_PAGES);
    expect(api.v1.listDeploymentMessages).toHaveBeenCalledTimes(MAX_DEPLOYMENT_MESSAGE_PAGES);
  });

  it("reads every page under the same deadline", async () => {
    const { service, api } = setup({
      pages: [
        { messages: [], nextCursor: "30-0-0" },
        { messages: [], nextCursor: null }
      ]
    });

    await service.getDeploymentRelatedMessages("akash1owner", "42");

    const [[, first], [, second]] = api.v1.listDeploymentMessages.mock.calls;
    expect(second?.signal).toBe(first?.signal);
  });

  it("returns null for a deployment chain-indexer has not indexed", async () => {
    const { service } = setup({ failure: new ApiError(404, {}, "GET /v1/deployments/{owner}/{dseq}/messages → 404") });

    expect(await service.getDeploymentRelatedMessages("akash1owner", "42")).toBeNull();
  });

  it("passes on any other failure so the caller can fall back", async () => {
    const failure = new ApiError(500, {}, "GET /v1/deployments/{owner}/{dseq}/messages → 500");
    const { service } = setup({ failure });

    await expect(service.getDeploymentRelatedMessages("akash1owner", "42")).rejects.toBe(failure);
  });

  it("passes on a failure that is not an api response", async () => {
    const failure = Object.assign(new Error("socket hang up"), { status: 404 });
    const { service } = setup({ failure });

    await expect(service.getDeploymentRelatedMessages("akash1owner", "42")).rejects.toBe(failure);
  });

  it("aborts the request once the configured timeout elapses", async () => {
    const { service, api } = setup({ pages: [{ messages: [], nextCursor: null }], timeoutMs: 1 });

    await service.getDeploymentRelatedMessages("akash1owner", "42");
    await new Promise(resolve => setTimeout(resolve, 20));

    const [, options] = api.v1.listDeploymentMessages.mock.calls[0];
    expect(options?.signal?.aborted).toBe(true);
  });

  function buildMessage(input: Partial<DeploymentMessage>): DeploymentMessage {
    return {
      height: 1,
      datetime: "2026-09-25T21:40:00.000Z",
      txHash: "00",
      txIndex: 0,
      index: 0,
      type: "/akash.deployment.v1beta4.MsgCreateDeployment",
      ...input
    };
  }

  function setup(input: { pages?: Page[]; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.listDeploymentMessages.mockRejectedValue(input.failure);
    } else {
      for (const page of input.pages ?? []) {
        api.v1.listDeploymentMessages.mockResolvedValueOnce({ data: page });
      }
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    };
    return { service: new ChainIndexerDeploymentMessagesService(api, config), api };
  }
});
