import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Delegations, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { RECENT_BLOCKS_WINDOW, ValidatorQueryService } from "@src/services/validator-query/validator-query.service";

const ALPHA_HEX = "0102030405060708090A0B0C0D0E0F1011121314";
const BETA_HEX = "1102030405060708090A0B0C0D0E0F1011121314";

describe(ValidatorQueryService.name, () => {
  it("lists every validator most tokens first, with each bonded one's share of the bonded tokens", async () => {
    const { service } = await setup();

    const validators = await service.list();

    expect(validators.map(validator => [validator.operatorAddress, validator.votingPowerShare])).toEqual([
      ["akashvaloper1beta", 0.75],
      ["akashvaloper1alpha", 0.25],
      ["akashvaloper1gamma", null],
      ["akashvaloper1delta", null]
    ]);
    expect(validators[1]).toMatchObject({ moniker: "Alpha", hexAddress: ALPHA_HEX, consensusAddress: expect.stringMatching(/^akashvalcons1/) });
  });

  it("lists only the validators with the requested status, keeping their share of all bonded tokens", async () => {
    const { service } = await setup();

    expect((await service.list("bonded")).map(validator => validator.operatorAddress)).toEqual(["akashvaloper1beta", "akashvaloper1alpha"]);
    expect((await service.list("unbonding")).map(validator => [validator.operatorAddress, validator.votingPowerShare])).toEqual([
      ["akashvaloper1gamma", null]
    ]);
  });

  it("returns a validator with its delegator count and the latest blocks it proposed", async () => {
    const { service } = await setup();

    const validator = await service.getByOperatorAddress("akashvaloper1alpha");

    expect(validator).toMatchObject({
      operatorAddress: "akashvaloper1alpha",
      details: "Alpha details",
      securityContact: "ops@alpha.example",
      minSelfDelegation: "1",
      unbondingHeight: 12,
      unbondingTime: "2026-12-01T00:00:00.000Z",
      votingPowerShare: 0.25,
      delegatorCount: 2,
      recentBlocks: { window: RECENT_BLOCKS_WINDOW, proposed: 2 }
    });
  });

  it("counts only the blocks inside the recent window", async () => {
    const { service, db } = await setup();
    await db.insert(Blocks).values(buildBlock(RECENT_BLOCKS_WINDOW + 2, BETA_HEX));

    expect((await service.getByOperatorAddress("akashvaloper1alpha"))?.recentBlocks.proposed).toBe(1);
  });

  it("counts nothing for a validator without delegators or a consensus address", async () => {
    const { service } = await setup();

    expect(await service.getByOperatorAddress("akashvaloper1delta")).toMatchObject({ delegatorCount: 0, recentBlocks: { proposed: 0 }, unbondingTime: null });
  });

  it("returns null for an operator address that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByOperatorAddress("akashvaloper1unknown")).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Delegations);
    await db.delete(Validators);
    await db.delete(Blocks);
    await db.delete(Accounts);

    await db.insert(Validators).values([
      {
        operatorAddress: "akashvaloper1alpha",
        hexAddress: ALPHA_HEX,
        moniker: "Alpha",
        details: "Alpha details",
        securityContact: "ops@alpha.example",
        minSelfDelegation: "1",
        unbondingHeight: 12,
        unbondingTime: new Date("2026-12-01T00:00:00Z"),
        status: "bonded",
        tokens: "1000"
      },
      { operatorAddress: "akashvaloper1beta", hexAddress: BETA_HEX, moniker: "Beta", status: "bonded", tokens: "3000" },
      { operatorAddress: "akashvaloper1gamma", moniker: "Gamma", status: "unbonding", tokens: "500", jailed: true },
      { operatorAddress: "akashvaloper1delta", moniker: "Delta" }
    ]);
    const [one, two, three] = await db.insert(Accounts).values([{ address: "akash1one" }, { address: "akash1two" }, { address: "akash1three" }]).returning();
    await db.insert(Delegations).values([
      { delegatorAccountId: one.id, validatorOperatorAddress: "akashvaloper1alpha", shares: "1" },
      { delegatorAccountId: two.id, validatorOperatorAddress: "akashvaloper1alpha", shares: "1" },
      { delegatorAccountId: three.id, validatorOperatorAddress: "akashvaloper1beta", shares: "1" }
    ]);
    await db.insert(Blocks).values([buildBlock(1, ALPHA_HEX), buildBlock(2, BETA_HEX), buildBlock(3, ALPHA_HEX)]);

    return { service: new ValidatorQueryService(db), db };
  }

  function buildBlock(height: number, proposerAddress: string) {
    return { height, datetime: new Date("2026-12-01T00:00:00Z"), hash: Buffer.from("01", "hex"), proposerAddress, txCount: 0 };
  }
});
