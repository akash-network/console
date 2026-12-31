import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { DeploymentMessage } from "@src/http-schemas/deployment-messages.schema";
import { DeploymentMessagesService } from "@src/services/deployment-messages/deployment-messages.service";

const OWNER = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("deploymentMessagesRouter", () => {
  it("lists the messages of the deployment with that owner and dseq", async () => {
    const { app, deploymentMessages } = setup();
    const messages: DeploymentMessage[] = [
      { height: 16, datetime: "2026-08-11T00:01:36.000Z", txHash: "AB12", txIndex: 0, index: 1, type: "/akash.deployment.v1beta4.MsgCloseDeployment" }
    ];
    deploymentMessages.list.mockResolvedValue({ messages, nextCursor: "16-0-1" });

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/messages`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { messages, nextCursor: "16-0-1" } });
    expect(deploymentMessages.list).toHaveBeenCalledWith(OWNER, "1234567", { limit: 100 });
  });

  it("passes the page size and the cursor of the previous page on", async () => {
    const { app, deploymentMessages } = setup();
    deploymentMessages.list.mockResolvedValue({ messages: [], nextCursor: null });

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/messages?limit=25&before=16-0-1`);

    expect(response.status).toBe(200);
    expect(deploymentMessages.list).toHaveBeenCalledWith(OWNER, "1234567", { limit: 25, before: "16-0-1" });
  });

  it("rejects a page size above 100 and a malformed cursor", async () => {
    const { app, deploymentMessages } = setup();

    expect((await app.request(`/v1/deployments/${OWNER}/1234567/messages?limit=101`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/messages?limit=0`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/1234567/messages?before=16-0`)).status).toBe(400);
    expect(deploymentMessages.list).not.toHaveBeenCalled();
  });

  it("answers 404 for a deployment that is not indexed", async () => {
    const { app, deploymentMessages } = setup();
    deploymentMessages.list.mockResolvedValue(null);

    const response = await app.request(`/v1/deployments/${OWNER}/1234567/messages`);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(expect.objectContaining({ code: "not_found", message: "Deployment not found" }));
  });

  it("serves a deployment without messages as an empty list", async () => {
    const { app, deploymentMessages } = setup();
    deploymentMessages.list.mockResolvedValue({ messages: [], nextCursor: null });

    const response = await app.request(`/v1/deployments/${OWNER}/1/messages`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { messages: [], nextCursor: null } });
  });

  it("rejects an owner that is not an akash address and a dseq that is not a number", async () => {
    const { app, deploymentMessages } = setup();

    expect((await app.request("/v1/deployments/cosmos1abc/1234567/messages")).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/12a/messages`)).status).toBe(400);
    expect((await app.request(`/v1/deployments/${OWNER}/${"1".repeat(21)}/messages`)).status).toBe(400);
    expect(deploymentMessages.list).not.toHaveBeenCalled();
  });

  function setup() {
    const deploymentMessages = mock<DeploymentMessagesService>();
    container.registerInstance(DeploymentMessagesService, deploymentMessages);
    return { app: createApp("api"), deploymentMessages };
  }
});
