import { describe, expect, it } from "vitest";

import { readBrowserId } from "./browser-id-cookie";

describe(readBrowserId.name, () => {
  it("reads the id from the feature flag session cookie", () => {
    expect(readBrowserId({ "unleash-session-id": "browser-1", theme: "dark" })).toBe("browser-1");
  });

  it("is unknown without that cookie", () => {
    expect(readBrowserId({ theme: "dark" })).toBeUndefined();
  });
});
