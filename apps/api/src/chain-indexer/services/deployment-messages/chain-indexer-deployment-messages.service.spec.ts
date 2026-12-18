import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";
import { mockDeep } from "vitest-mock-extended";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { ChainIndexerDeploymentMessagesService } from "./chain-indexer-deployment-messages.service";

type DeploymentMessage = Awaited<ReturnType<ChainIndexerApiClient["v1"]["listDeploymentMessages"]>>["data"][number];

describe(ChainIndexerDeploymentMessagesService.name, () => {
  it("serves the legacy shape, with each message's block time as a date", async () => {
    const { service, api } = setup({
      messages: [
        { height: 16, datetime: "2026-09-25T21:44:19.314Z", txHash: "AB12", txIndex: 0, index: 1, type: "/akash.deployment.v1beta4.MsgCloseDeployment" },
        { height: 10, datetime: "2026-09-25T21:40:00.000Z", txHash: "CD34", txIndex: 2, index: 0, type: "/akash.deployment.v1beta4.MsgCreateDeployment" }
      ]
    });

    const messages = await service.getDeploymentRelatedMessages("akash1owner", "42");

    expect(messages).toEqual([
      { txHash: "AB12", date: new Date("2026-09-25T21:44:19.314Z"), type: "/akash.deployment.v1beta4.MsgCloseDeployment" },
      { txHash: "CD34", date: new Date("2026-09-25T21:40:00.000Z"), type: "/akash.deployment.v1beta4.MsgCreateDeployment" }
    ]);
    expect(api.v1.listDeploymentMessages).toHaveBeenCalledWith({ owner: "akash1owner", dseq: "42" }, { signal: expect.any(AbortSignal) });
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
    const { service, api } = setup({ messages: [], timeoutMs: 1 });

    await service.getDeploymentRelatedMessages("akash1owner", "42");
    await new Promise(resolve => setTimeout(resolve, 20));

    const [, options] = api.v1.listDeploymentMessages.mock.calls[0];
    expect(options?.signal?.aborted).toBe(true);
  });

  function setup(input: { messages?: DeploymentMessage[]; failure?: Error; timeoutMs?: number }) {
    const api = mockDeep<ChainIndexerApiClient>();
    if (input.failure) {
      api.v1.listDeploymentMessages.mockRejectedValue(input.failure);
    } else {
      api.v1.listDeploymentMessages.mockResolvedValue({ data: input.messages ?? [] });
    }
    const config: ChainIndexerConfig = {
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.test",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000
    };
    return { service: new ChainIndexerDeploymentMessagesService(api, config), api };
  }
});
