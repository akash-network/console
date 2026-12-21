import { describe, expect, it } from "bun:test";

import { NotificationCommandDto } from "./NotificationCommand.dto";

const FEED_ENTRY = {
  type: "wallet_balance_alert",
  alertId: "4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b",
  userId: "0d3b5f7a-9c1e-4b2d-8f6a-7e5c3a1b9d0f",
  organizationId: "6a8c0e2f-4b6d-4f8a-9c2e-1b3d5f7a9c0e",
  projectId: "9e7c5a3f-1d0b-4e8c-a6f4-2b0d8e6c4a2f",
  dedupeKey: "wallet_balance_alert.4f1c2a8e-0b5d-4e6f-9a7b-1c2d3e4f5a6b.1"
};

const UNSUBSCRIBE = {
  url: "https://console.akash.network/unsubscribe?token=abc",
  oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=abc"
};

describe(NotificationCommandDto.name, () => {
  it("keeps the actions the email layout renders as buttons", () => {
    const actions = [
      { label: "Add credits", url: "https://console.akash.network/billing?openPayment=true" },
      { label: "Enable Auto Recharge", url: "https://console.akash.network/billing" }
    ];

    const result = NotificationCommandDto.schema.parse(command({ actions }));

    expect(result.payload.actions).toEqual(actions);
  });

  it("keeps the verification code the email layout renders as a block", () => {
    const result = NotificationCommandDto.schema.parse(command({ code: "418902" }));

    expect(result.payload.code).toBe("418902");
  });

  it("accepts a command without actions", () => {
    const result = NotificationCommandDto.schema.parse(command({}));

    expect(result.payload.actions).toBeUndefined();
  });

  it("rejects an action url that is not a url", () => {
    const result = NotificationCommandDto.schema.safeParse(command({ actions: [{ label: "Add credits", url: "not-a-url" }] }));

    expect(result.success).toBe(false);
  });

  it("keeps the feed entry of an alert that also shows in the activity feed", () => {
    const feedEntry = { ...FEED_ENTRY, type: "deployment_closed_alert", dedupeKey: "deployment_close.akash1owner.4242", dseq: "4242" };

    const result = NotificationCommandDto.schema.parse(command({ feedEntry }));

    expect(result.payload.feedEntry).toEqual(feedEntry);
  });

  it("keeps the feed entry of an alert set before organizations, which is filed in no organization or project", () => {
    const feedEntry = { ...FEED_ENTRY, organizationId: null, projectId: null };

    const result = NotificationCommandDto.schema.parse(command({ feedEntry }));

    expect(result.payload.feedEntry).toEqual(feedEntry);
  });

  it.each([
    ["an alert type the feed does not know", { ...FEED_ENTRY, type: "provider_maintenance_alert" }],
    ["no user to write it for", { ...FEED_ENTRY, userId: undefined }],
    ["a user id that is not a uuid", { ...FEED_ENTRY, userId: "user-1" }],
    ["an alert id that is not a uuid", { ...FEED_ENTRY, alertId: "alert-1" }],
    ["no organization it is filed in", { ...FEED_ENTRY, organizationId: undefined }],
    ["an organization id that is not a uuid", { ...FEED_ENTRY, organizationId: "team-1" }],
    ["a project id that is not a uuid", { ...FEED_ENTRY, projectId: "project-1" }],
    ["an empty dedupe key", { ...FEED_ENTRY, dedupeKey: "" }],
    ["an empty dseq", { ...FEED_ENTRY, dseq: "" }]
  ])("drops a feed entry with %s but keeps the notification, so its email still goes out", (_, feedEntry) => {
    const result = NotificationCommandDto.schema.parse(command({ code: "418902", feedEntry }));

    expect(result.payload).toEqual({
      summary: "Your Akash credits are running low",
      description: "Your remaining credits are <strong>$4.20</strong>.",
      code: "418902",
      feedEntry: undefined
    });
  });

  it("keeps the feed entries of a digest, each under its own summary, dropping a malformed one alone", () => {
    const feedEntries = [
      {
        ...FEED_ENTRY,
        type: "deployment_closed_alert",
        dedupeKey: "deployment_close.akash1owner.4242",
        dseq: "4242",
        summary: "Deployment 4242 is now closed"
      },
      { ...FEED_ENTRY, userId: "user-1" }
    ];

    const result = NotificationCommandDto.schema.parse(command({ feedEntries }));

    expect(result.payload.feedEntries).toEqual([feedEntries[0], undefined]);
  });

  it("drops feed entries that are not a list but keeps the notification", () => {
    const result = NotificationCommandDto.schema.parse(command({ feedEntries: FEED_ENTRY }));

    expect(result.payload.feedEntries).toBeUndefined();
  });

  it("keeps the unsubscribe links of a promotional email", () => {
    const result = NotificationCommandDto.schema.parse({ ...command({}), unsubscribe: UNSUBSCRIBE });

    expect(result.unsubscribe).toEqual(UNSUBSCRIBE);
  });

  it("accepts a command without unsubscribe links", () => {
    const result = NotificationCommandDto.schema.parse(command({}));

    expect(result.unsubscribe).toBeUndefined();
  });

  it("rejects an unsubscribe page that is not a url", () => {
    const result = NotificationCommandDto.schema.safeParse({ ...command({}), unsubscribe: { ...UNSUBSCRIBE, url: "unsubscribe" } });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["unsubscribe", "url"], format: "url" }));
  });

  it("rejects a one-click unsubscribe endpoint that is not a url", () => {
    const result = NotificationCommandDto.schema.safeParse({ ...command({}), unsubscribe: { ...UNSUBSCRIBE, oneClickUrl: "product-update-unsubscriptions" } });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["unsubscribe", "oneClickUrl"], format: "url" }));
  });

  it("rejects unsubscribe links that are not https", () => {
    const result = NotificationCommandDto.schema.safeParse({
      ...command({}),
      unsubscribe: {
        url: "http://console.akash.network/unsubscribe?token=abc",
        oneClickUrl: "http://console-api.akash.network/v1/product-update-unsubscriptions?token=abc"
      }
    });

    expect(result.error?.issues.map(issue => issue.path.join("."))).toEqual(["unsubscribe.url", "unsubscribe.oneClickUrl"]);
  });

  it.each([
    { case: "a line break", oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=abc\r\nBcc: someone@example.com" },
    { case: "a space", oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=a bc" },
    { case: "a tab", oneClickUrl: "https://console-api.akash.network/v1/product-update-unsubscriptions?token=a\tbc" }
  ])("rejects a one-click unsubscribe endpoint with $case, since it goes into an email header", ({ oneClickUrl }) => {
    const result = NotificationCommandDto.schema.safeParse({ ...command({}), unsubscribe: { ...UNSUBSCRIBE, oneClickUrl } });

    expect(result.error?.issues.map(issue => issue.path.join("."))).toEqual(["unsubscribe.oneClickUrl"]);
  });

  it("rejects an unsubscribe page with a leading space rather than trimming it", () => {
    const result = NotificationCommandDto.schema.safeParse({
      ...command({}),
      unsubscribe: { ...UNSUBSCRIBE, url: " https://console.akash.network/unsubscribe" }
    });

    expect(result.success).toBe(false);
  });

  it("keeps the one address a promotional email goes to", () => {
    const result = NotificationCommandDto.schema.parse({ ...command({}), unsubscribe: UNSUBSCRIBE, recipient: "owner@example.com" });

    expect(result.recipient).toBe("owner@example.com");
  });

  it("accepts a command without a recipient, which goes to every address on its channel", () => {
    const result = NotificationCommandDto.schema.parse(command({}));

    expect(result.recipient).toBeUndefined();
  });

  it("rejects a recipient that is not an email address", () => {
    const result = NotificationCommandDto.schema.safeParse({ ...command({}), recipient: "owner" });

    expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ["recipient"], format: "email" }));
  });

  function command(payload: {
    actions?: { label: string; url: string }[];
    code?: string;
    feedEntry?: Record<string, string | null | undefined>;
    feedEntries?: unknown;
  }) {
    return {
      notificationChannelId: "channel-1",
      notificationId: "creditsRunningLow.user-1",
      payload: {
        summary: "Your Akash credits are running low",
        description: "Your remaining credits are <strong>$4.20</strong>.",
        ...payload
      }
    };
  }
});
