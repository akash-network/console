import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import type { SanctionedRegionAccess } from "@src/user/model-schemas/account-status-event/account-status-event.schema";
import { buildSanctionedRegionAlertMessage } from "./sanctioned-region-alert-message";

describe(buildSanctionedRegionAlertMessage.name, () => {
  it("names the account, its ip, location, checkpoint and time, and says refunds are on hold once suspended", () => {
    const { userId, detectedAt } = setup();

    const message = buildSanctionedRegionAlertMessage({
      account: { id: userId, email: "a<b>&c@example.com" },
      userId,
      access: access({ countryCode: "UA", regionCode: "43", matchedCode: "UA-43", checkpoint: "checkout" }),
      outcome: "suspended",
      detectedAt,
      adminUrl: "https://admin.example.com"
    });

    expect(message.text).toBe(
      [
        ":rotating_light: *Account suspended: access from a sanctioned region*",
        `a&lt;b&gt;&amp;c@example.com · <https://admin.example.com/users/${userId}|Admin>`,
        `User ID: ${userId}`,
        "IP: 203.0.113.7 · Location: UA-43 (matched UA-43)",
        `At: checkout · ${detectedAt}`,
        "Leases are being closed and the user gets the generic review email. Hold refunds until the account is reinstated."
      ].join("\n")
    );
  });

  it("marks a reported access as no action taken and falls back to the user id without an account, admin url or ip", () => {
    const { userId, detectedAt } = setup();

    const message = buildSanctionedRegionAlertMessage({
      account: undefined,
      userId,
      access: access({ ip: null }),
      outcome: "reported",
      detectedAt
    });

    expect(message.text).toBe(
      [
        ":warning: *Access from a sanctioned region (report mode, no action taken)*",
        userId,
        `User ID: ${userId}`,
        "IP: unknown · Location: IR (matched IR)",
        `At: sign-in · ${detectedAt}`
      ].join("\n")
    );
  });

  function setup() {
    return { userId: faker.string.uuid(), detectedAt: faker.date.recent().toISOString() };
  }

  function access(overrides: Partial<SanctionedRegionAccess>): SanctionedRegionAccess {
    return { ip: "203.0.113.7", countryCode: "IR", regionCode: null, matchedCode: "IR", checkpoint: "sign_in", ...overrides };
  }
});
