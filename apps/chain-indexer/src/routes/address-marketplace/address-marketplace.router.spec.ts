import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { AddressMarketplaceTotals } from "@src/http-schemas/address-marketplace.schema";
import { AddressMarketplaceService } from "@src/services/address-marketplace/address-marketplace.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("addressMarketplaceRouter", () => {
  it("serves what the address spends and earns", async () => {
    const { app, marketplace } = setup();
    const totals: AddressMarketplaceTotals = {
      deployments: { total: 3, active: 1 },
      spending: [{ hardware: "gpu", denom: "uact", amount: "120", leases: 2, activeLeases: 1, amountPerBlock: "1.5" }],
      provider: { hostUri: "https://provider.example:8443", isRegistered: true, earnings: [] }
    };
    marketplace.readTotals.mockResolvedValue(totals);

    const response = await app.request(`/v1/addresses/${ADDRESS}/marketplace-totals`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: totals });
    expect(marketplace.readTotals).toHaveBeenCalledWith(ADDRESS);
  });

  it("rejects an address that is not an akash account address", async () => {
    const { app, marketplace } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/marketplace-totals")).status).toBe(400);
    expect(marketplace.readTotals).not.toHaveBeenCalled();
  });

  function setup() {
    const marketplace = mock<AddressMarketplaceService>();
    container.registerInstance(AddressMarketplaceService, marketplace);
    return { app: createApp("api"), marketplace };
  }
});
