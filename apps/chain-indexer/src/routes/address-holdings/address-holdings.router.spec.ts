import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { AddressHoldingsService } from "@src/services/address-holdings/address-holdings.service";
import { ChainHoldingsService } from "@src/services/chain-holdings/chain-holdings.service";

const ADDRESS = "akash1faed65xmjvzhf34ahknxhs0s47ltz3htwdas4m";
const VALIDATOR = { operatorAddress: "akashvaloper1alpha", moniker: "Alpha", status: "bonded" as const, jailed: false };

describe("addressHoldingsRouter", () => {
  it("serves everything the address holds", async () => {
    const { app, chainHoldings } = setup();
    const holdings = { height: 5, time: "2026-12-22T00:00:00.000Z", account: null, tokens: [], delegations: [], unbondings: [] };
    chainHoldings.read.mockResolvedValue(holdings);

    const response = await app.request(`/v1/addresses/${ADDRESS}/holdings`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: holdings });
    expect(chainHoldings.read).toHaveBeenCalledWith(ADDRESS);
  });

  it("has no holdings to serve before a block is indexed", async () => {
    const { app, chainHoldings } = setup();
    chainHoldings.read.mockResolvedValue(null);

    const response = await app.request(`/v1/addresses/${ADDRESS}/holdings`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: "No block is indexed yet" });
  });

  it("refuses a mistyped address before asking the chain", async () => {
    const { app, chainHoldings } = setup();

    const response = await app.request(`/v1/addresses/${ADDRESS.slice(0, -1)}q/holdings`);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Invalid akash address");
    expect(chainHoldings.read).not.toHaveBeenCalled();
  });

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
    const chainHoldings = mock<ChainHoldingsService>();
    container.registerInstance(ChainHoldingsService, chainHoldings);
    return { app: createApp("api"), addressHoldings, chainHoldings };
  }
});
