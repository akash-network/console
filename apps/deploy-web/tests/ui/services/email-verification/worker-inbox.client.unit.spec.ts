import { afterEach, describe, expect, it, vi } from "bun:test";

import type { EmailLink } from "./inbox-client";
import { WorkerInboxClient } from "./worker-inbox.client";

describe(WorkerInboxClient.name, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("generateEmail", () => {
    it("generates a unique address on the configured domain", () => {
      const { client } = setup();

      expect(client.generateEmail()).toMatch(/^e2e-[0-9a-f]{8}@e2e\.example\.test$/);
    });
  });

  describe("fetchMessages", () => {
    it("requests the encoded recipient with the bearer token and maps message metadata", async () => {
      const { client, fetchMock } = setup({ messages: [{ id: "m1", receivedMs: 123, subject: "Hi", text: "code 111111" }] });

      const messages = await client.fetchMessages("probe@e2e.example.test");

      expect(fetchMock).toHaveBeenCalledWith("https://inbox.test/messages/probe%40e2e.example.test", {
        headers: { Authorization: "Bearer secret" },
        signal: expect.any(AbortSignal)
      });
      expect(messages).toEqual([{ id: "m1", receivedMs: 123, subject: "Hi" }]);
    });

    it("passes on the links the worker kept for each message", async () => {
      const links = [{ text: "Delete my account", href: "https://console.test/user/confirm-delete#token=abc" }];
      const { client } = setup({ messages: [{ id: "m1", receivedMs: 123, subject: "Confirm", text: "body", links }] });

      const messages = await client.fetchMessages("probe@e2e.example.test");

      expect(messages).toEqual([{ id: "m1", receivedMs: 123, subject: "Confirm", links }]);
    });

    it("throws with status and body when the worker responds with an error", async () => {
      const { client } = setup({ response: new Response("nope", { status: 401 }) });

      await expect(client.fetchMessages("probe@e2e.example.test")).rejects.toThrow("Inbox worker request failed (401): nope");
    });

    it("aborts the request when the worker does not respond within the timeout", async () => {
      vi.useFakeTimers();
      const { client } = setup({ hangsUntilAborted: true });

      const pending = client.fetchMessages("probe@e2e.example.test");
      const assertion = expect(pending).rejects.toThrow(/aborted/i);
      await vi.advanceTimersByTimeAsync(10_000);

      await assertion;
      vi.useRealTimers();
    });
  });

  describe("fetchMessageBody", () => {
    it("serves the body cached by the last fetchMessages call without another request", async () => {
      const { client, fetchMock } = setup({ messages: [{ id: "m1", receivedMs: 1, subject: "Hi", text: "the body" }] });
      await client.fetchMessages("probe@e2e.example.test");

      await expect(client.fetchMessageBody("probe@e2e.example.test", "m1")).resolves.toBe("the body");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("throws for a message id that was never listed", async () => {
      const { client } = setup();

      await expect(client.fetchMessageBody("probe@e2e.example.test", "missing")).rejects.toThrow(/no body for message missing/);
    });
  });

  function setup(input?: {
    messages?: Array<{ id: string; receivedMs: number; subject: string; text: string; links?: EmailLink[] }>;
    response?: Response;
    hangsUntilAborted?: boolean;
  }) {
    const fetchMock = input?.hangsUntilAborted
      ? vi.fn((_url: string, init: RequestInit) => hangUntilAborted(init.signal))
      : vi.fn().mockResolvedValue(input?.response ?? Response.json(input?.messages ?? []));
    vi.stubGlobal("fetch", fetchMock);

    const client = new WorkerInboxClient({
      apiUrl: "https://inbox.test",
      apiToken: "secret",
      emailDomain: "e2e.example.test"
    });

    return { client, fetchMock };
  }
});

function hangUntilAborted(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted", "AbortError")));
  });
}
