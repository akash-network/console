import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";
const VALIDATOR = { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded" as const, jailed: false };

describe("addressHoldingsRouter", () => {
  it("serves the address's balances", async () => {
    const { app, addressHoldings } = setup();
    addressHoldings.listBalances.mockResolvedValue([{ denom: "uakt", amount: "10" }]);

    const response = await app.request(`/v1/addresses/${ADDRESS}/balances`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { balances: [{ denom: "uakt", amount: "10" }] } });
    expect(addressHoldings.listBalances).toHaveBeenCalledWith(ADDRESS);
  });

  it("serves the address's delegations", async () => {
    const { app, addressHoldings } = setup();
    const delegations = [{ validator: VALIDATOR, shares: "1.000000000000000000", amount: "1" }];
    addressHoldings.listDelegations.mockResolvedValue(delegations);

    const response = await app.request(`/v1/addresses/${ADDRESS}/delegations`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { delegations } });
    expect(addressHoldings.listDelegations).toHaveBeenCalledWith(ADDRESS);
  });

  it("serves the address's unbonding entries", async () => {
    const { app, addressHoldings } = setup();
    const unbondings = [{ validator: VALIDATOR, creationHeight: 5, completionTime: "2026-12-30T00:00:00.000Z", initialBalance: "2", balance: "2" }];
    addressHoldings.listUnbondings.mockResolvedValue(unbondings);

    const response = await app.request(`/v1/addresses/${ADDRESS}/unbondings`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { unbondings } });
    expect(addressHoldings.listUnbondings).toHaveBeenCalledWith(ADDRESS);
  });

  it("rejects an address that is not an akash account address on every holdings route", async () => {
    const { app, addressHoldings } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/balances")).status).toBe(400);
    expect((await app.request("/v1/addresses/cosmos1abc/delegations")).status).toBe(400);
    expect((await app.request("/v1/addresses/cosmos1abc/unbondings")).status).toBe(400);
    expect(addressHoldings.listBalances).not.toHaveBeenCalled();
    expect(addressHoldings.listDelegations).not.toHaveBeenCalled();
    expect(addressHoldings.listUnbondings).not.toHaveBeenCalled();
  });

  function setup() {
    const addressHoldings = mock<AddressHoldingsService>();
    container.registerInstance(AddressHoldingsService, addressHoldings);
    return { app: createApp("api"), addressHoldings };
  }
});
