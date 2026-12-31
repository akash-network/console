import { describe, expect, it } from "vitest";

import { isCloudflareToken, NEW_CLOUDFLARE_TOKEN_URL } from "./cloudflareTokenUrl";

describe("NEW_CLOUDFLARE_TOKEN_URL", () => {
  it("asks Cloudflare for nothing beyond editing DNS and reading zones", () => {
    const { origin, pathname, searchParams } = new URL(NEW_CLOUDFLARE_TOKEN_URL);

    expect(origin + pathname).toBe("https://dash.cloudflare.com/profile/api-tokens");
    expect(JSON.parse(searchParams.get("permissionGroupKeys")!)).toEqual([
      { key: "dns", type: "edit" },
      { key: "zone", type: "read" }
    ]);
    expect(searchParams.get("accountId")).toBe("*");
    expect(searchParams.get("zoneId")).toBe("all");
    expect(searchParams.get("name")).toBe("Akash Console failover");
  });
});

describe(isCloudflareToken.name, () => {
  it.each(["a".repeat(20), "cfut_Ab-9_".padEnd(255, "x")])("accepts %s", token => {
    expect(isCloudflareToken(token)).toBe(true);
  });

  it.each(["", "a".repeat(19), "a".repeat(256), `${"a".repeat(20)} b`, `Bearer ${"a".repeat(40)}`, `${"a".repeat(20)}!`])("refuses %j", token => {
    expect(isCloudflareToken(token)).toBe(false);
  });
});
