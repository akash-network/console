import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { ListProviderLeasesResponse } from "@src/http-schemas/provider-leases.schema";
import { ProviderLeasesService } from "@src/services/provider-leases/provider-leases.service";

const PROVIDER = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("providerLeasesRouter", () => {
  it("lists all of a provider's leases with the default page size", async () => {
    const { app, providerLeases } = setup();
    const leases: ListProviderLeasesResponse["data"]["leases"] = [
      {
        owner: "akash1owner",
        dseq: "1234567",
        gseq: 1,
        oseq: 1,
        bseq: 0,
        state: "active",
        price: { denom: "uact", amount: "2.000000000000000000" },
        microUsdPerBlock: 2,
        createdHeight: 110,
        createdAt: "2026-12-01T00:00:00.000Z",
        closedHeight: null,
        closedAt: null,
        predictedClosedHeight: "900000"
      }
    ];
    providerLeases.list.mockResolvedValue({ leases, nextCursor: "110-42-1-1-0" });

    const response = await app.request(`/v1/providers/${PROVIDER}/leases`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { leases, nextCursor: "110-42-1-1-0" } });
    expect(providerLeases.list).toHaveBeenCalledWith(PROVIDER, { state: "all", limit: 50 });
  });

  it("passes the state, page size and cursor of the previous page on", async () => {
    const { app, providerLeases } = setup();
    providerLeases.list.mockResolvedValue({ leases: [], nextCursor: null });

    await app.request(`/v1/providers/${PROVIDER}/leases?state=active&limit=200&before=110-42-1-1-0`);
    await app.request(`/v1/providers/${PROVIDER}/leases?state=closed`);

    expect(providerLeases.list.mock.calls).toEqual([
      [PROVIDER, { state: "active", limit: 200, before: "110-42-1-1-0" }],
      [PROVIDER, { state: "closed", limit: 50 }]
    ]);
  });

  it("rejects a malformed owner, state, page size or cursor", async () => {
    const { app, providerLeases } = setup();

    expect((await app.request("/v1/providers/akash1short/leases")).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?state=open`)).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?limit=201`)).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?limit=0`)).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?before=110-42-1-1`)).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?before=x110-42-1-1-0`)).status).toBe(400);
    expect((await app.request(`/v1/providers/${PROVIDER}/leases?before=110-42-1-1-1234567890`)).status).toBe(400);
    expect(providerLeases.list).not.toHaveBeenCalled();
  });

  function setup() {
    const providerLeases = mock<ProviderLeasesService>();
    container.registerInstance(ProviderLeasesService, providerLeases);
    return { app: createApp("api"), providerLeases };
  }
});
