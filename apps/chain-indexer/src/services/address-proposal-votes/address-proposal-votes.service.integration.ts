import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Proposals, ProposalVotes } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { AddressProposalVotesService } from "@src/services/address-proposal-votes/address-proposal-votes.service";

const YES = [{ option: "yes" as const, weight: "1.000000000000000000" }];
const NO = [{ option: "no" as const, weight: "1.000000000000000000" }];

describe(AddressProposalVotesService.name, () => {
  it("lists the address's vote on each proposal, newest proposal first", async () => {
    const { service } = await setup();

    expect(await service.list("akash1alice")).toEqual([
      { id: 3, title: null, kind: expect.any(String), status: "voting_period", vote: { options: YES, height: 101, datetime: null } },
      { id: 1, title: "Upgrade", kind: "text", status: "passed", vote: { options: NO, height: 100, datetime: "2026-06-15T00:00:00.000Z" } }
    ]);
  });

  it("lists nothing for an address that never voted or was never seen", async () => {
    const { service } = await setup();

    expect(await service.list("akash1carol")).toEqual([]);
    expect(await service.list("akash1nobody")).toEqual([]);
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [Blocks, ProposalVotes, Proposals, Accounts]) {
      await db.delete(table);
    }

    const [alice, bob] = await db
      .insert(Accounts)
      .values([{ address: "akash1alice" }, { address: "akash1bob" }, { address: "akash1carol" }])
      .returning();
    await db.insert(Blocks).values({ height: 100, datetime: new Date("2026-06-15T00:00:00Z"), hash: Buffer.from([1]), proposerAddress: "P", txCount: 1 });
    await db.insert(Proposals).values([
      { id: 1, status: "passed", title: "Upgrade", messages: [], submitHeight: 1 },
      { id: 2, status: "passed", title: "Skipped", messages: [], submitHeight: 1 },
      { id: 3, status: "voting_period", submitHeight: 1, votingEndTime: new Date("2099-12-31T00:00:00Z") }
    ]);
    await db.insert(ProposalVotes).values([
      { proposalId: 1, voterAccountId: alice.id, options: NO, height: 100 },
      { proposalId: 2, voterAccountId: bob.id, options: YES, height: 100 },
      { proposalId: 3, voterAccountId: alice.id, options: YES, height: 101 }
    ]);

    return { service: container.resolve(AddressProposalVotesService) };
  }
});
