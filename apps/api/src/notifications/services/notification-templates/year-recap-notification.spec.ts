import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";

import type { YearRecapView } from "@src/year-recap/lib/year-recap-view/year-recap-view";
import { yearRecapNotification } from "./year-recap-notification";

describe(yearRecapNotification.name, () => {
  it("addresses the recap to the account, once per person and year", () => {
    const { notification, user } = setup();

    expect(notification.notificationId).toBe(`yearRecap.2026.${user.id}`);
    expect(notification.user).toEqual({ id: user.id, email: user.email });
  });

  it("titles the email with the year and summarizes it in plain text", () => {
    const { notification } = setup({ deployments: "121" });

    expect(notification.payload).toMatchObject({ summary: "Your 2026 on Akash Console", description: "You created 121 deployments on Akash Console in 2026." });
  });

  it("summarizes a single deployment in the singular", () => {
    const { notification } = setup({ deployments: "1" });

    expect(notification.payload.description).toBe("You created 1 deployment on Akash Console in 2026.");
  });

  it("links a recap with a next step to a new deployment", () => {
    const { notification } = setup({ nextStep: "Your next deployment is one accepted bid away from going live." });

    expect(notification.payload.html).toContain(
      '<a href="https://console.akash.network/new-deployment?utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-2026&amp;utm_content=deploy-now" class="cta-link"'
    );
  });

  it("names the campaign in the links after the recap's year", () => {
    const { notification } = setup({ year: 2027 });

    expect(notification.payload.html).toContain("utm_campaign=year-recap-2027&amp;utm_content=open-console");
    expect(notification.payload.html).not.toContain("year-recap-2026");
  });

  it("carries the rendered recap with tagged links, and leaves the unsubscribe link and postal address for the notifications service to fill in", () => {
    const { notification } = setup({ deployments: "121" });

    expect(notification.payload.html).toContain(">121</h1>");
    expect(notification.payload.html).toContain(
      '<a href="https://console.akash.network/?utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-2026&amp;utm_content=open-console" class="cta-link"'
    );
    expect(notification.payload.html).toContain(
      '<a href="https://console.akash.network/user/settings?utm_source=email&amp;utm_medium=email&amp;utm_campaign=year-recap-2026&amp;utm_content=email-preferences"'
    );
    expect(notification.payload.html).toContain('<a href="{{unsubscribeUrl}}"');
    expect(notification.payload.html).toContain(">{{postalAddress}}</p>");
  });

  function setup(view: Partial<YearRecapView> = {}) {
    const user = { id: faker.string.uuid(), email: faker.internet.email() };
    const notification = yearRecapNotification(user, {
      view: {
        year: 2026,
        windowLabel: "Jan 1 – Nov 30, 2026",
        greeting: "Here's your year.",
        deployments: "121",
        months: [{ letter: "J", heightPx: 92, isBusiest: true }],
        busiestMonth: "January, 121 deployments",
        stats: [],
        ...view
      },
      consoleUrl: "https://console.akash.network"
    });

    return { notification, user };
  }
});
