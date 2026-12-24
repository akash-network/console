import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { Accounts, Blocks, BlockSignatures, ConsensusAddresses, Delegations, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { RECENT_BLOCKS_WINDOW, ValidatorQueryService } from "@src/services/validator-query/validator-query.service";
import { ValidatorUptimeService } from "@src/services/validator-uptime/validator-uptime.service";
import type { ValidatorVotingRecordService } from "@src/services/validator-voting-record/validator-voting-record.service";

const ALPHA_HEX = "0102030405060708090A0B0C0D0E0F1011121314";
const BETA_HEX = "1102030405060708090A0B0C0D0E0F1011121314";
const SIGNATURE_WINDOW_BLOCKS = 5;
const ALPHA_VOTING_RECORD = { createdTime: "2026-01-01T00:00:00.000Z", possible: 10, cast: 7 };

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
    expect((await service.list("unbonding")).map(validator => [validator.operatorAddress, validator.votingPowerShare])).toEqual([["akashvaloper1gamma", null]]);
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

  it("tells since when a validator is out of the active set, and nothing for an active one", async () => {
    const { service } = await setup();

    expect((await service.getByOperatorAddress("akashvaloper1gamma"))?.inactiveSince).toBe("2026-12-01T00:00:00.000Z");
    expect((await service.getByOperatorAddress("akashvaloper1alpha"))?.inactiveSince).toBeNull();
    expect((await service.getByOperatorAddress("akashvaloper1delta"))?.inactiveSince).toBeNull();
  });

  it("does not know since when while the block it left at is not indexed", async () => {
    const { service, db } = await setup();
    await db.delete(Blocks);

    expect((await service.getByOperatorAddress("akashvaloper1gamma"))?.inactiveSince).toBeNull();
  });

  it("returns what the operator's own account delegates, in tokens after a slash", async () => {
    const { service } = await setup();

    expect((await service.getByOperatorAddress("akashvaloper1alpha"))?.selfDelegation).toBe("333");
    expect((await service.getByOperatorAddress("akashvaloper1beta"))?.selfDelegation).toBe("0");
    expect((await service.getByOperatorAddress("akashvaloper1gamma"))?.selfDelegation).toBeNull();
    expect((await service.getByOperatorAddress("akashvaloper1delta"))?.selfDelegation).toBeNull();
  });

  it("returns the rewards and commission nobody has withdrawn", async () => {
    const { service } = await setup();

    expect(await service.getByOperatorAddress("akashvaloper1alpha")).toMatchObject({
      outstandingRewards: [{ denom: "uakt", amount: "12.5" }],
      accumulatedCommission: [{ denom: "uakt", amount: "2.5" }]
    });
    expect(await service.getByOperatorAddress("akashvaloper1beta")).toMatchObject({ outstandingRewards: null, accumulatedCommission: null });
  });

  it("returns each validator's voting record, empty for one without any", async () => {
    const { service, votingRecord } = await setup();

    expect((await service.list()).map(validator => validator.votingRecord.cast)).toEqual([0, 7, 0, 0]);
    expect((await service.getByOperatorAddress("akashvaloper1alpha"))?.votingRecord).toEqual(ALPHA_VOTING_RECORD);
    expect((await service.getByOperatorAddress("akashvaloper1beta"))?.votingRecord).toEqual({ createdTime: null, possible: 0, cast: 0 });
    expect(votingRecord.listByOperatorAddress.mock.calls).toEqual([[], ["akashvaloper1alpha"], ["akashvaloper1beta"]]);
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

  it("embeds each listed validator's uptime over the signature window, with zero counts for one outside every counted set", async () => {
    const { service } = await setup({ withSignatures: true });

    const uptimes = Object.fromEntries((await service.list()).map(validator => [validator.operatorAddress, validator.uptime]));

    const window = { window: SIGNATURE_WINDOW_BLOCKS, fromHeight: 1, toHeight: 3 };
    expect(uptimes).toEqual({
      akashvaloper1beta: { ...window, signed: 3, missed: 0, ratio: 1 },
      akashvaloper1alpha: { ...window, signed: 2, missed: 1, ratio: 2 / 3 },
      akashvaloper1gamma: { ...window, signed: 0, missed: 0, ratio: null },
      akashvaloper1delta: { ...window, signed: 0, missed: 0, ratio: null }
    });
  });

  it("embeds an empty uptime window in the list before the first commit signature is stored", async () => {
    const { service } = await setup();

    expect((await service.list())[0].uptime).toEqual({ window: SIGNATURE_WINDOW_BLOCKS, fromHeight: null, toHeight: null, signed: 0, missed: 0, ratio: null });
  });

  it("returns a validator's uptime and its precommit and proposal at each recent height", async () => {
    const { service } = await setup({ withSignatures: true });

    const validator = await service.getByOperatorAddress("akashvaloper1alpha");

    expect(validator?.uptime).toEqual({ window: SIGNATURE_WINDOW_BLOCKS, fromHeight: 1, toHeight: 3, signed: 2, missed: 1, ratio: 2 / 3 });
    expect(validator?.recentBlocks).toEqual({
      window: RECENT_BLOCKS_WINDOW,
      proposed: 2,
      signatures: [
        { height: 3, signature: "missed", proposed: true },
        { height: 2, signature: "nil", proposed: false },
        { height: 1, signature: "commit", proposed: true }
      ]
    });
  });

  it("serves no signed heights for a validator without a consensus address", async () => {
    const { service } = await setup({ withSignatures: true });

    const validator = await service.getByOperatorAddress("akashvaloper1delta");

    expect(validator?.uptime).toMatchObject({ signed: 0, missed: 0, ratio: null });
    expect(validator?.recentBlocks.signatures.map(block => [block.signature, block.proposed])).toEqual([
      ["none", false],
      ["none", false],
      ["none", false]
    ]);
  });

  it("returns null for an operator address that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.getByOperatorAddress("akashvaloper1unknown")).toBeNull();
  });

  async function setup(input?: { withSignatures?: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(BlockSignatures);
    await db.delete(ConsensusAddresses);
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
        accountAddress: "akash1one",
        status: "bonded",
        tokens: "1000",
        delegatorShares: "3",
        outstandingRewards: [{ denom: "uakt", amount: "12.5" }],
        accumulatedCommission: [{ denom: "uakt", amount: "2.5" }]
      },
      {
        operatorAddress: "akashvaloper1beta",
        accountAddress: "akash1two",
        hexAddress: BETA_HEX,
        moniker: "Beta",
        status: "bonded",
        tokens: "3000",
        delegatorShares: "3000"
      },
      { operatorAddress: "akashvaloper1gamma", moniker: "Gamma", status: "unbonding", tokens: "500", jailed: true, unbondingHeight: 2 },
      { operatorAddress: "akashvaloper1delta", accountAddress: "akash1three", moniker: "Delta" }
    ]);
    const [one, two, three] = await db
      .insert(Accounts)
      .values([{ address: "akash1one" }, { address: "akash1two" }, { address: "akash1three" }])
      .returning();
    await db.insert(Delegations).values([
      { delegatorAccountId: one.id, validatorOperatorAddress: "akashvaloper1alpha", shares: "1" },
      { delegatorAccountId: two.id, validatorOperatorAddress: "akashvaloper1alpha", shares: "1" },
      { delegatorAccountId: three.id, validatorOperatorAddress: "akashvaloper1beta", shares: "1" }
    ]);
    await db.insert(Blocks).values([buildBlock(1, ALPHA_HEX), buildBlock(2, BETA_HEX), buildBlock(3, ALPHA_HEX)]);

    if (input?.withSignatures) {
      await seedSignatures(db);
    }

    const uptime = new ValidatorUptimeService(db, mock<EnvConfig>({ VALIDATOR_SIGNATURE_WINDOW_BLOCKS: SIGNATURE_WINDOW_BLOCKS }));
    const votingRecord = mock<ValidatorVotingRecordService>();
    votingRecord.listByOperatorAddress.mockResolvedValue(new Map([["akashvaloper1alpha", ALPHA_VOTING_RECORD]]));
    return { service: new ValidatorQueryService(db, uptime, votingRecord), votingRecord, db };
  }

  async function seedSignatures(db: ChainDatabase) {
    const [alpha, beta] = await db
      .insert(ConsensusAddresses)
      .values([{ hexAddress: ALPHA_HEX }, { hexAddress: BETA_HEX }])
      .returning();
    await db.insert(BlockSignatures).values([
      { height: 1, signedValidatorIds: [alpha.id, beta.id], nilValidatorIds: [], missedValidatorIds: [], unidentifiedMissedCount: 0 },
      { height: 2, signedValidatorIds: [beta.id], nilValidatorIds: [alpha.id], missedValidatorIds: [], unidentifiedMissedCount: 0 },
      { height: 3, signedValidatorIds: [beta.id], nilValidatorIds: [], missedValidatorIds: [alpha.id], unidentifiedMissedCount: 0 }
    ]);
  }

  function buildBlock(height: number, proposerAddress: string) {
    return { height, datetime: new Date("2026-12-01T00:00:00Z"), hash: Buffer.from("01", "hex"), proposerAddress, txCount: 0 };
  }
});
