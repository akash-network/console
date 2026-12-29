import { createInstance, Identify, Types } from "@amplitude/analytics-browser";
import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createLinkTokenRedactionPlugin } from "./link-token-redaction.plugin";

const SENT_ADDRESS = "http://localhost:3000/user/confirm-delete?ref=mail&token=[redacted]#token=[redacted]";

describe(createLinkTokenRedactionPlugin.name, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(window.history, "pushState");
    Reflect.deleteProperty(window.history, "replaceState");
    window.history.replaceState(null, "", "/");
    window.sessionStorage.clear();
  });

  it("keeps link tokens out of everything Amplitude sends about the page it is on and the one before", async () => {
    const { client, sentEvents, token } = await setup();

    await client.track("create_deployment", { nested: { links: [`/invitations#token=${token}`] }, count: 2 }).promise;
    window.history.pushState(null, "", "/deployments");
    await client.track("close_deployment").promise;
    await client.identify(new Identify().set("initial_referrer", `https://console.test/unsubscribe?token=${token}`)).promise;

    const events = sentEvents();
    expect(JSON.stringify(events)).not.toContain(token);
    expect(events.find(({ event_type }) => event_type === "[Amplitude] Page Viewed")?.event_properties).toMatchObject({
      "[Amplitude] Page Location": SENT_ADDRESS
    });
    expect(events.find(({ event_type }) => event_type === "create_deployment")?.event_properties).toMatchObject({
      nested: { links: ["/invitations#token=[redacted]"] },
      count: 2,
      "[Amplitude] Page Location": SENT_ADDRESS
    });
    expect(events.find(({ event_type }) => event_type === "close_deployment")?.event_properties).toMatchObject({
      "[Amplitude] Page Location": "http://localhost:3000/deployments",
      "[Amplitude] Previous Page Location": SENT_ADDRESS
    });
    expect(events.find(({ user_properties }) => user_properties?.$set)?.user_properties).toEqual({
      $set: { initial_referrer: "https://console.test/unsubscribe?token=[redacted]" }
    });
  });

  async function setup() {
    const token = faker.string.alphanumeric(43);
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({ code: 200 }));
      })
    );
    window.history.replaceState(null, "", `/user/confirm-delete?ref=mail&token=${token}#token=${token}`);

    const client = createInstance();
    onTestFinished(() => client.setOptOut(true));
    client.add(createLinkTokenRedactionPlugin());
    await client.init(faker.string.uuid(), { fetchRemoteConfig: false, enableDiagnostics: false, flushIntervalMillis: 1, logLevel: Types.LogLevel.None })
      .promise;

    const sentEvents = () => bodies.flatMap(body => (JSON.parse(body) as { events: Types.Event[] }).events);

    return { client, sentEvents, token };
  }
});
