import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { DeploymentBid } from "@src/http-schemas/deployment-bids.schema";
import { DeploymentBidsService } from "@src/services/deployment-bids/deployment-bids.service";

const OWNER = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("deploymentBidsRouter", () => {
  it("lists the bids of the deployment with that owner and dseq with the default page size", async () => {
    const { app, deploymentBids } = setup();
    const bids: DeploymentBid[] = [
      {
        gseq: 1,
        oseq: 1,
        bseq: 0,
        provider: "akash1provider",
        state: "closed",
        outcome: "lost",
        price: { denom: "uakt", amount: "1.500000000000000000" },
        microUsdPerBlock: 3.75,
        createdHeight: 101,
        createdAt: "2026-12-01T00:00:00.000Z",
        closedHeight: 150,
        closedAt: "2026-12-01T00:05:00.000Z",
        closedBySettlement: false
      }
    ];
    deploymentBids.list.mockResolvedValue({ bids, nextCursor: "1-1-0-42" });

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/bids`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { bids, nextCursor: "1-1-0-42" } });
    expect(deploymentBids.list).toHaveBeenCalledWith(OWNER, "1234567", { limit: 100 });
  });

  it("passes the page size and the cursor of the previous page on", async () => {
    const { app, deploymentBids } = setup();
    deploymentBids.list.mockResolvedValue({ bids: [], nextCursor: null });

    await app.request(`/v1/deployments/${OWNER}/1234567/bids?limit=500&after=1-2-0-42`);

    expect(deploymentBids.list).toHaveBeenCalledWith(OWNER, "1234567", { limit: 500, after: "1-2-0-42" });
  });

  it("passes on a cursor holding the largest provider account id", async () => {
    const { app, deploymentBids } = setup();
    deploymentBids.list.mockResolvedValue({ bids: [], nextCursor: null });

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/bids?after=1-2-0-2147483647`);

    expect(response.status).toBe(200);
    expect(deploymentBids.list).toHaveBeenCalledWith(OWNER, "1234567", { limit: 100, after: "1-2-0-2147483647" });
  });

  it("returns 404 for a deployment that is not indexed", async () => {
    const { app, deploymentBids } = setup();
    deploymentBids.list.mockResolvedValue(null);

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/bids`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ code: "not_found", message: "Deployment not found" }));
  });

  it("rejects a malformed owner, dseq, page size or cursor", async () => {
    const { app, deploymentBids } = setup();

    expect((await app.request(`/v1/deployments/akash1short/1234567/bids`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/12a/bids`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?limit=501`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?limit=0`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?after=1-1-0`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?after=1-1-0-42x`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?after=1-1-0-2147483648`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/bids?after=1-1-0-12345678901`)).status).toBe(400);
    expect(deploymentBids.list).not.toHaveBeenCalled();
  });

  function setup() {
    const deploymentBids = mock<DeploymentBidsService>();
    container.registerInstance(DeploymentBidsService, deploymentBids);
    return { app: createApp("api"), deploymentBids };
  }
});
