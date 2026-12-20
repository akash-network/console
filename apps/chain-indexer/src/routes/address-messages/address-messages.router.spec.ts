import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { AddressMessage } from "@src/http-schemas/address-messages.schema";
import { AddressMessagesService } from "@src/services/address-messages/address-messages.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("addressMessagesRouter", () => {
  it("lists the address's messages with the default page size", async () => {
    const { app, addressMessages } = setup();
    const messages: AddressMessage[] = [
      {
        height: 12,
        datetime: "2026-12-01T00:00:00.000Z",
        txIndex: 1,
        txHash: "AB".repeat(32),
        code: 0,
        index: 0,
        type: "/cosmos.bank.v1beta1.MsgSend",
        data: { from_address: ADDRESS }
      }
    ];
    addressMessages.list.mockResolvedValue({ messages, nextCursor: "12-1-0" });

    const response = await app.request(`/v1/addresses/${ADDRESS}/messages`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { messages, nextCursor: "12-1-0" } });
    expect(addressMessages.list).toHaveBeenCalledWith(ADDRESS, { limit: 20 });
  });

  it("passes on a type, a page size and the cursor of the page before", async () => {
    const { app, addressMessages } = setup();
    addressMessages.list.mockResolvedValue({ messages: [], nextCursor: null });

    const response = await app.request(`/v1/addresses/${ADDRESS}/messages?type=/cosmos.bank.v1beta1.MsgSend&limit=100&before=12-1-0`);

    expect(response.status).toBe(200);
    expect(addressMessages.list).toHaveBeenCalledWith(ADDRESS, { type: "/cosmos.bank.v1beta1.MsgSend", limit: 100, before: "12-1-0" });
  });

  it("rejects a malformed address, type, page size and cursor", async () => {
    const { app, addressMessages } = setup();
    const path = `/v1/addresses/${ADDRESS}/messages`;

    expect((await app.request("/v1/addresses/akashvaloper1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv/messages")).status).toBe(400);
    expect((await app.request(`${path}?type=cosmos.bank.v1beta1.MsgSend`)).status).toBe(400);
    expect((await app.request(`${path}?limit=101`)).status).toBe(400);
    expect((await app.request(`${path}?limit=0`)).status).toBe(400);
    expect((await app.request(`${path}?before=12-1`)).status).toBe(400);
    expect((await app.request(`${path}?before=1234567890123456-0-0`)).status).toBe(400);
    expect(addressMessages.list).not.toHaveBeenCalled();
  });

  function setup() {
    const addressMessages = mock<AddressMessagesService>();
    container.registerInstance(AddressMessagesService, addressMessages);
    return { app: createApp("api"), addressMessages };
  }
});
