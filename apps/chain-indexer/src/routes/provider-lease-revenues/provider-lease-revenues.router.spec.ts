import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { ProviderLeaseRevenuesService } from "@src/services/provider-lease-revenues/provider-lease-revenues.service";

describe("providerLeaseRevenuesRouter", () => {
  it("lists what each provider earned from the leases taken with the memo after the block", async () => {
    const { app, providerLeaseRevenues } = setup();
    const revenues = [{ hostUri: "https://provider.example:8443", usdEarned: "12.34" }];
    providerLeaseRevenues.list.mockResolvedValue(revenues);

    const response = await app.request("/v1/provider-lease-revenues?memo=managed%20wallet%20tx&afterHeight=18515430");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: revenues });
    expect(providerLeaseRevenues.list).toHaveBeenCalledWith({ memo: "managed wallet tx", afterHeight: 18515430 });
  });

  it("rejects a missing, empty or oversized memo and a malformed block", async () => {
    const { app, providerLeaseRevenues } = setup();

    expect((await app.request("/v1/provider-lease-revenues?afterHeight=1")).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=&afterHeight=1")).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=m&afterHeight=9223372036854775808")).status).toBe(400);
    expect((await app.request(`/v1/provider-lease-revenues?memo=${"m".repeat(257)}&afterHeight=1`)).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=m")).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=m&afterHeight=-1")).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=m&afterHeight=1.5")).status).toBe(400);
    expect((await app.request("/v1/provider-lease-revenues?memo=managed%00wallet&afterHeight=1")).status).toBe(400);
    expect(providerLeaseRevenues.list).not.toHaveBeenCalled();
  });

  it("accepts a memo of 256 characters and block zero", async () => {
    const { app, providerLeaseRevenues } = setup();
    providerLeaseRevenues.list.mockResolvedValue([]);

    expect((await app.request(`/v1/provider-lease-revenues?memo=${"m".repeat(256)}&afterHeight=0`)).status).toBe(200);
  });

  function setup() {
    const providerLeaseRevenues = mock<ProviderLeaseRevenuesService>();
    container.registerInstance(ProviderLeaseRevenuesService, providerLeaseRevenues);
    return { app: createApp("api"), providerLeaseRevenues };
  }
});
