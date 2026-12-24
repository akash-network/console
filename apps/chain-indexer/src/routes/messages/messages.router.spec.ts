import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { ListedMessage } from "@src/http-schemas/messages.schema";
import { MessageQueryService } from "@src/services/message-query/message-query.service";

const TYPE = "type=/cosmos.authz.v1beta1.MsgGrant";

describe("messagesRouter", () => {
  it("lists the messages of the type in the range of blocks", async () => {
    const { app, messageQuery } = setup();
    const messages: ListedMessage[] = [
      { height: 120, datetime: "2026-12-01T00:01:36.000Z", txIndex: 1, index: 0, type: "/cosmos.authz.v1beta1.MsgGrant", data: { granter: "akash1granter" } }
    ];
    messageQuery.listByType.mockResolvedValue({ messages, nextCursor: "120-1-0" });

    const response = await app.request(`/v1/messages?${TYPE}&fromHeight=100&toHeight=200`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { messages, nextCursor: "120-1-0" } });
    expect(messageQuery.listByType).toHaveBeenCalledWith({ type: "/cosmos.authz.v1beta1.MsgGrant", fromHeight: 100, toHeight: 200, limit: 500 });
  });

  it("passes on a page size and the cursor of the page before", async () => {
    const { app, messageQuery } = setup();
    messageQuery.listByType.mockResolvedValue({ messages: [], nextCursor: null });

    const response = await app.request(`/v1/messages?${TYPE}&fromHeight=1&toHeight=500000&limit=1000&after=120-1-0`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { messages: [], nextCursor: null } });
    expect(messageQuery.listByType).toHaveBeenCalledWith(expect.objectContaining({ fromHeight: 1, toHeight: 500000, limit: 1000, after: "120-1-0" }));
  });

  it("rejects a range of more than five hundred thousand blocks", async () => {
    const { app, messageQuery } = setup();

    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=1&toHeight=500001`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=9223372036854775808&toHeight=9223372036854775808`)).status).toBe(400);
    expect(messageQuery.listByType).not.toHaveBeenCalled();
  });

  it("rejects a range that ends before it starts and accepts one of a single block", async () => {
    const { app, messageQuery } = setup();
    messageQuery.listByType.mockResolvedValue({ messages: [], nextCursor: null });

    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=200&toHeight=199`)).status).toBe(400);
    expect(messageQuery.listByType).not.toHaveBeenCalled();
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=200&toHeight=200`)).status).toBe(200);
  });

  it("rejects a malformed type, range, page size and cursor", async () => {
    const { app, messageQuery } = setup();
    const range = "fromHeight=100&toHeight=200";

    expect((await app.request(`/v1/messages?${range}`)).status).toBe(400);
    expect((await app.request(`/v1/messages?type=cosmos.authz.v1beta1.MsgGrant&${range}`)).status).toBe(400);
    expect((await app.request(`/v1/messages?type=/cosmos%20authz&${range}`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=0&toHeight=200`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=100&toHeight=0`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=100`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&fromHeight=1.5&toHeight=200`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&${range}&limit=0`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&${range}&limit=1001`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&${range}&after=120-1`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&${range}&after=120-1-0;drop`)).status).toBe(400);
    expect((await app.request(`/v1/messages?${TYPE}&${range}&after=9223372036854775808-1-0`)).status).toBe(400);
    expect(messageQuery.listByType).not.toHaveBeenCalled();
  });

  function setup() {
    const messageQuery = mock<MessageQueryService>();
    container.registerInstance(MessageQueryService, messageQuery);
    return { app: createApp("api"), messageQuery };
  }
});
