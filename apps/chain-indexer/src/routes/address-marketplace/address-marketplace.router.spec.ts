import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { AddressMarketplaceTotals, AddressProposalVotes } from "@src/http-schemas/address-marketplace.schema";
import { AddressMarketplaceService } from "@src/services/address-marketplace/address-marketplace.service";
import { AddressProposalVotesService } from "@src/services/address-proposal-votes/address-proposal-votes.service";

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

  it("serves the votes the address cast", async () => {
    const { app, proposalVotes } = setup();
    const votes: AddressProposalVotes = [
      { id: 7, title: "Upgrade", kind: "text", status: "passed", vote: { options: [{ option: "yes", weight: "1.0" }], height: 5, datetime: null } }
    ];
    proposalVotes.list.mockResolvedValue(votes);

    const response = await app.request(`/v1/addresses/${ADDRESS}/proposal-votes`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: votes });
    expect(proposalVotes.list).toHaveBeenCalledWith(ADDRESS);
  });

  it("rejects an address that is not an akash account address", async () => {
    const { app, marketplace, proposalVotes } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/marketplace-totals")).status).toBe(400);
    expect((await app.request("/v1/addresses/cosmos1abc/proposal-votes")).status).toBe(400);
    expect(marketplace.readTotals).not.toHaveBeenCalled();
    expect(proposalVotes.list).not.toHaveBeenCalled();
  });

  function setup() {
    const marketplace = mock<AddressMarketplaceService>();
    const proposalVotes = mock<AddressProposalVotesService>();
    container.registerInstance(AddressMarketplaceService, marketplace);
    container.registerInstance(AddressProposalVotesService, proposalVotes);
    return { app: createApp("api"), marketplace, proposalVotes };
  }
});
