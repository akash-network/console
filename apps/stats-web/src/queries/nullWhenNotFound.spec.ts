import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it } from "vitest";

import { nullWhenNotFound } from "./nullWhenNotFound";

describe(nullWhenNotFound.name, () => {
  it("passes an answer on", async () => {
    expect(await nullWhenNotFound(Promise.resolve("answer"))).toBe("answer");
  });

  it.each([400, 404])("turns a %i into null", async status => {
    expect(await nullWhenNotFound(Promise.reject(new ApiError(status, null, "No such thing")))).toBeNull();
  });

  it("passes any other failure on", async () => {
    await expect(nullWhenNotFound(Promise.reject(new ApiError(503, null, "Unavailable")))).rejects.toThrow("Unavailable");
    await expect(nullWhenNotFound(Promise.reject(new Error("Offline")))).rejects.toThrow("Offline");
  });
});
