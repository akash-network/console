import { describe, expect, it } from "vitest";

import { envSchema } from "./env.config";

describe("envSchema", () => {
  const PROVIDER_INVENTORY_API_URL = "http://provider-inventory.local";

  it("defaults the provider inventory request timeout to 10 seconds when it is unset", () => {
    expect(envSchema.parse({ PROVIDER_INVENTORY_API_URL }).PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS).toBe(10_000);
  });

  it.each(["", "   "])("defaults the provider inventory request timeout to 10 seconds when it is blank (%j)", value => {
    expect(envSchema.parse({ PROVIDER_INVENTORY_API_URL, PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: value }).PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS).toBe(10_000);
  });

  it("reads the provider inventory request timeout from the environment", () => {
    expect(envSchema.parse({ PROVIDER_INVENTORY_API_URL, PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: "2500" }).PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS).toBe(2500);
  });

  it.each(["0", "-1", "1.5", "abc"])("rejects a provider inventory request timeout of %j", value => {
    expect(() => envSchema.parse({ PROVIDER_INVENTORY_API_URL, PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: value })).toThrow();
  });
});
