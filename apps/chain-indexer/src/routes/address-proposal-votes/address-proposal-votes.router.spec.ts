import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import type { AddressProposalVotes } from "@src/http-schemas/address-proposal-votes.schema";
import { AddressProposalVotesService } from "@src/services/address-proposal-votes/address-proposal-votes.service";

const ADDRESS = "akash1xvavd9cad6cxk4k3ac8jwsahfwp4xlwe2s08nv";

describe("addressProposalVotesRouter", () => {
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
    const { app, proposalVotes } = setup();

    expect((await app.request("/v1/addresses/cosmos1abc/proposal-votes")).status).toBe(400);
    expect(proposalVotes.list).not.toHaveBeenCalled();
  });

  function setup() {
    const proposalVotes = mock<AddressProposalVotesService>();
    container.registerInstance(AddressProposalVotesService, proposalVotes);
    return { app: createApp("api"), proposalVotes };
  }
});
