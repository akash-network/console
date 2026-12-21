import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { GrantChange } from "@src/http-schemas/grant-changes.schema";
import { GrantChangesService } from "@src/services/grant-changes/grant-changes.service";

const GRANTER = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";
const GRANTEE = "akash1hst55aav7mfquv82npu8s7hyfye7sjtjec4qu4";
const PATH = `/v1/grants/${GRANTER}/${GRANTEE}/changes`;
const MSG_TYPE = "msgTypeUrl=/akash.escrow.v1.MsgAccountDeposit";

describe("grantChangesRouter", () => {
  it("lists the grant's changes between the block and the transaction", async () => {
    const { app, grantChanges } = setup();
    const changes: GrantChange[] = [
      {
        height: 120,
        txIndex: 1,
        msgIndex: 0,
        type: "/akash.escrow.v1.MsgAccountDeposit",
        data: { signer: GRANTEE },
        spentByGranter: ["5uact"],
        receivedByGranter: []
      }
    ];
    grantChanges.list.mockResolvedValue(changes);

    const response = await app.request(`${PATH}?${MSG_TYPE}&afterHeight=100&beforeHeight=130&beforeTxIndex=2`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: changes });
    expect(grantChanges.list).toHaveBeenCalledWith({
      granter: GRANTER,
      grantee: GRANTEE,
      msgTypeUrl: "/akash.escrow.v1.MsgAccountDeposit",
      afterHeight: 100,
      before: { height: 130, txIndex: 2 }
    });
  });

  it("answers 409 while the event log does not reach the transaction's block", async () => {
    const { app, grantChanges } = setup();
    grantChanges.list.mockResolvedValue(null);

    const response = await app.request(`${PATH}?${MSG_TYPE}&afterHeight=100&beforeHeight=130&beforeTxIndex=2`);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(expect.objectContaining({ message: "The event log does not reach that block yet" }));
  });

  it("serves a grant without changes as an empty list", async () => {
    const { app, grantChanges } = setup();
    grantChanges.list.mockResolvedValue([]);

    const response = await app.request(`${PATH}?${MSG_TYPE}&afterHeight=0&beforeHeight=10000&beforeTxIndex=0`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
  });

  it("rejects a span of more than ten thousand blocks", async () => {
    const { app, grantChanges } = setup();

    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=0&beforeHeight=10001&beforeTxIndex=0`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=9223372036854775808&beforeHeight=9223372036854775808&beforeTxIndex=0`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=0&beforeHeight=10&beforeTxIndex=2147483648`)).status).toBe(400);
    expect(grantChanges.list).not.toHaveBeenCalled();
  });

  it("rejects malformed parties, message type and positions", async () => {
    const { app, grantChanges } = setup();
    const range = "afterHeight=100&beforeHeight=130&beforeTxIndex=2";

    expect((await app.request(`/v1/grants/cosmos1abc/${GRANTEE}/changes?${MSG_TYPE}&${range}`)).status).toBe(400);
    expect((await app.request(`/v1/grants/${GRANTER}/cosmos1abc/changes?${MSG_TYPE}&${range}`)).status).toBe(400);
    expect((await app.request(`${PATH}?${range}`)).status).toBe(400);
    expect((await app.request(`${PATH}?msgTypeUrl=akash.escrow.v1.MsgAccountDeposit&${range}`)).status).toBe(400);
    expect((await app.request(`${PATH}?msgTypeUrl=/akash.escrow%20v1&${range}`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=-1&beforeHeight=130&beforeTxIndex=2`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=100&beforeHeight=0&beforeTxIndex=2`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=100&beforeHeight=130&beforeTxIndex=-1`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=1.5&beforeHeight=130&beforeTxIndex=2`)).status).toBe(400);
    expect((await app.request(`${PATH}?${MSG_TYPE}&afterHeight=100&beforeHeight=130`)).status).toBe(400);
    expect(grantChanges.list).not.toHaveBeenCalled();
  });

  function setup() {
    const grantChanges = mock<GrantChangesService>();
    container.registerInstance(GrantChangesService, grantChanges);
    return { app: createApp("api"), grantChanges };
  }
});
