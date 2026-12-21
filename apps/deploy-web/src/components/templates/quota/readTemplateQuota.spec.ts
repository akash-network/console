import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "bun:test";

import { readTemplateQuota } from "./readTemplateQuota";

const QUOTA_MESSAGE = "Your organization reached its limit of 20 templates. Delete templates you no longer need, or add credits to raise the limit to 500.";

describe(readTemplateQuota.name, () => {
  it("returns the server's message", () => {
    expect(readTemplateQuota(new ApiError(403, { code: "template_quota_reached", message: QUOTA_MESSAGE }, "403"))).toBe(QUOTA_MESSAGE);
  });

  it.each([
    ["missing", undefined],
    ["blank", ""],
    ["not text", 12]
  ])("falls back to its own wording when the message is %s", (_, message) => {
    expect(readTemplateQuota(new ApiError(403, { code: "template_quota_reached", message }, "403"))).toBe(
      "Your organization reached its limit on templates. Delete templates you no longer need to save new ones."
    );
  });

  it.each([
    ["another 403", new ApiError(403, { code: "forbidden", message: "You cannot create templates" }, "403")],
    ["a 403 without a body", new ApiError(403, null, "403")],
    ["another failure", new Error("template_quota_reached")]
  ])("ignores %s", (_, error) => {
    expect(readTemplateQuota(error)).toBeUndefined();
  });
});
