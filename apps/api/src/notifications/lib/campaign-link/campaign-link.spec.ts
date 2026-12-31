import { describe, expect, it } from "vitest";

import { campaignLink } from "./campaign-link";

describe(campaignLink.name, () => {
  it("tags a link with the email source and medium, the campaign and the button", () => {
    expect(campaignLink("https://console.akash.network/new-deployment", { campaign: "year-recap-2026", content: "deploy-now" })).toBe(
      "https://console.akash.network/new-deployment?utm_source=email&utm_medium=email&utm_campaign=year-recap-2026&utm_content=deploy-now"
    );
  });

  it("keeps the query a link already has and replaces any tags it carried", () => {
    expect(campaignLink("https://console.akash.network/?tab=gpu&utm_source=web", { campaign: "launch", content: "cta" })).toBe(
      "https://console.akash.network/?tab=gpu&utm_source=email&utm_medium=email&utm_campaign=launch&utm_content=cta"
    );
  });
});
