import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { GpuDeployment } from "@src/http-schemas/gpu-deployment-bids.schema";
import { GpuDeploymentBidsService } from "@src/services/gpu-deployment-bids/gpu-deployment-bids.service";

describe("gpuDeploymentBidsRouter", () => {
  it("lists the single-gpu deployments created from the block on with their bids", async () => {
    const { app, gpuDeploymentBids } = setup();
    const deployments: GpuDeployment[] = [
      {
        owner: "akash1owner",
        dseq: "1234567",
        createdHeight: 120,
        bids: [
          {
            height: 121,
            datetime: "2026-12-01T00:01:36.000Z",
            txHash: "AB12",
            type: "/akash.market.v1beta5.MsgCreateBid",
            data: { price: { denom: "uact", amount: "3.4" } }
          }
        ]
      }
    ];
    gpuDeploymentBids.list.mockResolvedValue({ deployments, nextCursor: "120-42" });

    const response = await app.request("/v1/gpu-deployment-bids?minHeight=100");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { deployments, nextCursor: "120-42" } });
    expect(gpuDeploymentBids.list).toHaveBeenCalledWith({ minHeight: 100, limit: 200 });
  });

  it("passes on a page size and the cursor of the page before", async () => {
    const { app, gpuDeploymentBids } = setup();
    gpuDeploymentBids.list.mockResolvedValue({ deployments: [], nextCursor: null });

    const response = await app.request("/v1/gpu-deployment-bids?minHeight=1&limit=500&after=120-42");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { deployments: [], nextCursor: null } });
    expect(gpuDeploymentBids.list).toHaveBeenCalledWith({ minHeight: 1, limit: 500, after: "120-42" });
  });

  it("rejects a missing or malformed block, page size and cursor", async () => {
    const { app, gpuDeploymentBids } = setup();

    expect((await app.request("/v1/gpu-deployment-bids")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=0")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=9223372036854775808")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=1.5")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&limit=0")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&limit=501")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&after=120")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&after=120-42;drop")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&after=9223372036854775808-42")).status).toBe(400);
    expect((await app.request("/v1/gpu-deployment-bids?minHeight=100&after=120-9223372036854775808")).status).toBe(400);
    expect(gpuDeploymentBids.list).not.toHaveBeenCalled();
  });

  function setup() {
    const gpuDeploymentBids = mock<GpuDeploymentBidsService>();
    container.registerInstance(GpuDeploymentBidsService, gpuDeploymentBids);
    return { app: createApp("api"), gpuDeploymentBids };
  }
});
