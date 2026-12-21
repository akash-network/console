import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { DeploymentDeposit } from "@src/http-schemas/deployment-deposits.schema";
import { DeploymentDepositsService } from "@src/services/deployment-deposits/deployment-deposits.service";

const OWNER = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";
const OTHER_OWNER = "akash1hst55aav7mfquv82npu8s7hyfye7sjtjec4qu4";
const WINDOW = "from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z";

describe("deploymentDepositsRouter", () => {
  it("lists the deposits of the owners in the window", async () => {
    const { app, deploymentDeposits } = setup();
    const deposits: DeploymentDeposit[] = [
      {
        owner: OWNER,
        dseq: "1234567",
        kind: "top_up",
        height: 16,
        datetime: "2026-12-01T00:01:36.000Z",
        txHash: "AB12",
        denom: "uakt",
        amount: "500000",
        microUsd: 250000
      }
    ];
    deploymentDeposits.list.mockResolvedValue({ deposits, nextCursor: "16-0-42" });

    const response = await app.request(`/v1/deployment-deposits?owners=${OWNER},${OTHER_OWNER}&${WINDOW}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { deposits, nextCursor: "16-0-42" } });
    expect(deploymentDeposits.list).toHaveBeenCalledWith({
      owners: [OWNER, OTHER_OWNER],
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-02T00:00:00.000Z"),
      limit: 500
    });
  });

  it("narrows to one deployment, a page size and the page after a cursor when given", async () => {
    const { app, deploymentDeposits } = setup();
    deploymentDeposits.list.mockResolvedValue({ deposits: [], nextCursor: null });

    const response = await app.request(`/v1/deployment-deposits?owners=${OWNER}&dseq=1234567&limit=1000&after=16-0-42&${WINDOW}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { deposits: [], nextCursor: null } });
    expect(deploymentDeposits.list).toHaveBeenCalledWith(expect.objectContaining({ owners: [OWNER], dseq: "1234567", limit: 1000, after: "16-0-42" }));
  });

  it("rejects a missing or malformed owner, dseq or window", async () => {
    const { app, deploymentDeposits } = setup();
    const tooManyOwners = Array.from({ length: 21 }, () => OWNER).join(",");

    expect((await app.request(`/v1/deployment-deposits?${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=cosmos1abc&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER},&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${tooManyOwners}&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&dseq=12a&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&from=2026-12-01T00:00:00.000Z`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&from=yesterday&to=2026-12-02T00:00:00.000Z`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&limit=0&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&limit=1001&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&after=16-0&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&after=16-0-42;drop&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&after=9223372036854775808-0-42&${WINDOW}`)).status).toBe(400);
    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&after=16-0-9223372036854775808&${WINDOW}`)).status).toBe(400);
    expect(deploymentDeposits.list).not.toHaveBeenCalled();
  });

  it.each([
    ["in year zero", "from=0000-01-01T00:00:00Z&to=0000-01-02T00:00:00Z"],
    ["before 1970", "from=1969-12-31T00:00:00Z&to=1970-01-02T00:00:00Z"],
    ["whose offset pushes it past 9999-12-30", "from=9999-12-29T00:00:00Z&to=9999-12-30T23:00:00-05:00"]
  ])("rejects a window bound %s", async (_case, window) => {
    const { app, deploymentDeposits } = setup();

    expect((await app.request(`/v1/deployment-deposits?owners=${OWNER}&${window}`)).status).toBe(400);
    expect(deploymentDeposits.list).not.toHaveBeenCalled();
  });

  it("accepts a window from the first instant of 1970 and one ending just before 9999-12-31", async () => {
    const { app, deploymentDeposits } = setup();
    deploymentDeposits.list.mockResolvedValue({ deposits: [], nextCursor: null });

    const firstInstant = await app.request(`/v1/deployment-deposits?owners=${OWNER}&from=1970-01-01T00:00:00Z&to=1970-01-02T00:00:00Z`);
    const lastInstant = await app.request(`/v1/deployment-deposits?owners=${OWNER}&from=9999-12-30T00:00:00Z&to=9999-12-30T23:59:59.999Z`);

    expect(firstInstant.status).toBe(200);
    expect(lastInstant.status).toBe(200);
  });

  it("accepts twenty owners", async () => {
    const { app, deploymentDeposits } = setup();
    deploymentDeposits.list.mockResolvedValue({ deposits: [], nextCursor: null });
    const owners = Array.from({ length: 20 }, () => OWNER).join(",");

    expect((await app.request(`/v1/deployment-deposits?owners=${owners}&${WINDOW}`)).status).toBe(200);
  });

  it("serves the newest block whose deposits are indexed", async () => {
    const { app, deploymentDeposits } = setup();
    deploymentDeposits.findTip.mockResolvedValue({ height: 16, datetime: "2026-12-01T00:01:36.000Z", rebuilding: true });

    const response = await app.request("/v1/deployment-deposits/tip");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { height: 16, datetime: "2026-12-01T00:01:36.000Z", rebuilding: true } });
  });

  it("answers 404 for the tip while no block is indexed", async () => {
    const { app, deploymentDeposits } = setup();
    deploymentDeposits.findTip.mockResolvedValue(null);

    const response = await app.request("/v1/deployment-deposits/tip");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ code: "not_found", message: "No block is indexed yet" }));
  });

  function setup() {
    const deploymentDeposits = mock<DeploymentDepositsService>();
    container.registerInstance(DeploymentDepositsService, deploymentDeposits);
    return { app: createApp("api"), deploymentDeposits };
  }
});
