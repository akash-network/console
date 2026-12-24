import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Blocks, BlockSignatures, ConsensusAddresses, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { BlockSignaturesService } from "@src/services/block-signatures/block-signatures.service";

describe(BlockSignaturesService.name, () => {
  it("sorts a block's validators by what they did, the largest stake first and those without a record last", async () => {
    const { service } = await setup();

    expect(await service.getByHeight(2)).toEqual({
      status: "recorded",
      signed: [
        { hexAddress: "BIG", operatorAddress: "akashvaloper1big", moniker: "Big", avatarUrl: "https://keybase.example/big.png" },
        { hexAddress: "SMALL", operatorAddress: "akashvaloper1small", moniker: "Small", avatarUrl: null },
        { hexAddress: "GONE", operatorAddress: null, moniker: null, avatarUrl: null }
      ],
      votedNil: [{ hexAddress: "NIL", operatorAddress: null, moniker: null, avatarUrl: null }],
      missed: [{ hexAddress: "AWAY", operatorAddress: null, moniker: null, avatarUrl: null }],
      unidentifiedMissedCount: 2
    });
  });

  it("returns a block nobody is known to have signed", async () => {
    const { service, db } = await setup();
    await db.update(BlockSignatures).set({ signedValidatorIds: [], nilValidatorIds: [], missedValidatorIds: [] });

    expect(await service.getByHeight(2)).toEqual({ status: "recorded", signed: [], votedNil: [], missed: [], unidentifiedMissedCount: 2 });
  });

  it("reports the newest block's signatures as pending", async () => {
    const { service } = await setup();

    expect(await service.getByHeight(3)).toEqual({ status: "pending", signed: [], votedNil: [], missed: [], unidentifiedMissedCount: 0 });
  });

  it("reports an older block's signatures as not kept", async () => {
    const { service } = await setup();

    expect(await service.getByHeight(1)).toEqual({ status: "not_kept", signed: [], votedNil: [], missed: [], unidentifiedMissedCount: 0 });
  });

  it("returns null for a height that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByHeight(99)).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BlockSignatures);
    await db.delete(ConsensusAddresses);
    await db.delete(Validators);
    await db.delete(Blocks);
    await db.insert(Blocks).values(
      [1, 2, 3].map(height => ({
        height,
        datetime: new Date(Date.UTC(2026, 7, 11, 0, 0, height)),
        hash: Buffer.from([height]),
        parentHash: null,
        proposerAddress: "BIG",
        txCount: 0
      }))
    );
    await db.insert(Validators).values([
      { operatorAddress: "akashvaloper1small", accountAddress: "akash1small", hexAddress: "SMALL", moniker: "Small", tokens: "5" },
      {
        operatorAddress: "akashvaloper1big",
        accountAddress: "akash1big",
        hexAddress: "BIG",
        moniker: "Big",
        tokens: "10",
        keybaseAvatarUrl: "https://keybase.example/big.png"
      }
    ]);
    const addresses = await db
      .insert(ConsensusAddresses)
      .values(["GONE", "SMALL", "BIG", "NIL", "AWAY"].map(hexAddress => ({ hexAddress })))
      .returning();
    const idOf = (hexAddress: string) => addresses.find(address => address.hexAddress === hexAddress)!.id;
    await db.insert(BlockSignatures).values({
      height: 2,
      signedValidatorIds: [idOf("GONE"), idOf("SMALL"), idOf("BIG")],
      nilValidatorIds: [idOf("NIL")],
      missedValidatorIds: [idOf("AWAY")],
      unidentifiedMissedCount: 2
    });

    return { service: container.resolve(BlockSignaturesService), db };
  }
});
