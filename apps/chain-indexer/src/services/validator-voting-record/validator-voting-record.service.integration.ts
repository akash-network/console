import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Messages, MessageTypes, Proposals, ProposalVotes, Transactions, Validators } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import { ValidatorVotingRecordService } from "@src/services/validator-voting-record/validator-voting-record.service";

const YES = [{ option: "yes" as const, weight: "1.000000000000000000" }];
const GENESIS_VALIDATOR = "akashvaloper1genesis";
const LATE_VALIDATOR = "akashvaloper1late";

describe(ValidatorVotingRecordService.name, () => {
  it("counts the ended votes since each validator was created, and which of them it cast", async () => {
    const { service } = await setup();

    expect(Object.fromEntries(await service.listByOperatorAddress())).toEqual({
      [GENESIS_VALIDATOR]: { createdTime: null, possible: 3, cast: 2 },
      [LATE_VALIDATOR]: { createdTime: "2026-06-15T00:00:00.000Z", possible: 1, cast: 0 }
    });
  });

  it("counts for one validator only when asked to", async () => {
    const { service } = await setup();

    expect([...(await service.listByOperatorAddress(LATE_VALIDATOR)).keys()]).toEqual([LATE_VALIDATOR]);
  });

  it("dates a validator from its first successful creation", async () => {
    const { service, insertCreation } = await setup();
    await insertCreation({ height: 50, time: "2026-01-01T00:00:00Z", code: 5 });
    await insertCreation({ height: 60, time: "2026-05-01T00:00:00Z" });

    expect((await service.listByOperatorAddress()).get(LATE_VALIDATOR)).toEqual({ createdTime: "2026-05-01T00:00:00.000Z", possible: 2, cast: 0 });
  });

  it("lists every proposal a validator could vote on, the open one included, with its vote", async () => {
    const { service } = await setup();

    const record = await service.listProposals(GENESIS_VALIDATOR);

    expect(record).toMatchObject({ createdTime: null, possible: 3, cast: 2 });
    expect(record?.proposals.map(({ id, status, vote }) => [id, status, vote?.options ?? null])).toEqual([
      [5, "voting_period", YES],
      [4, "rejected", null],
      [3, "passed", YES],
      [2, "failed", YES]
    ]);
    expect(record?.proposals[2]).toEqual({
      id: 3,
      title: "Proposal 3",
      kind: "text",
      status: "passed",
      votingEndTime: "2026-06-01T00:00:00.000Z",
      vote: { options: YES, height: 100, datetime: "2026-06-15T00:00:00.000Z" }
    });
  });

  it("leaves out the proposals decided before the validator was created", async () => {
    const { service } = await setup();

    expect((await service.listProposals(LATE_VALIDATOR))?.proposals.map(({ id, vote }) => [id, vote])).toEqual([
      [5, null],
      [4, null]
    ]);
  });

  it("returns null for a validator that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.listProposals("akashvaloper1unknown")).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [Messages, Transactions, Blocks, ProposalVotes, Proposals, Validators, Accounts]) {
      await db.delete(table);
    }

    const [genesis] = await db.insert(Accounts).values({ address: "akash1genesis" }).returning();
    await db.insert(Validators).values([
      { operatorAddress: GENESIS_VALIDATOR, accountAddress: "akash1genesis" },
      { operatorAddress: LATE_VALIDATOR, accountAddress: "akash1late" }
    ]);
    await db.insert(Proposals).values([
      { id: 1, status: "passed", votingEndTime: new Date("2020-12-01T00:00:00Z") },
      { id: 2, status: "failed", submitHeight: 1, votingStartTime: new Date("2026-04-01T00:00:00Z"), votingEndTime: new Date("2026-04-08T00:00:00Z") },
      { id: 3, status: "passed", submitHeight: 1, title: "Proposal 3", messages: [], votingEndTime: new Date("2026-06-01T00:00:00Z") },
      { id: 4, status: "rejected", submitHeight: 1, votingEndTime: new Date("2026-07-01T00:00:00Z") },
      { id: 5, status: "voting_period", submitHeight: 1, votingEndTime: new Date("2026-12-31T00:00:00Z") },
      { id: 6, status: "failed", submitHeight: 1 }
    ]);
    await db.insert(ProposalVotes).values([2, 3, 5].map(proposalId => ({ proposalId, voterAccountId: genesis.id, options: YES, height: 100 })));

    const insertCreation = async ({ height, time, code = 0 }: { height: number; time: string; code?: number }) => {
      const type = "/cosmos.staking.v1beta1.MsgCreateValidator";
      const [messageType] = await db.insert(MessageTypes).values({ type }).onConflictDoUpdate({ target: MessageTypes.type, set: { type } }).returning();
      await db.insert(Blocks).values({ height, datetime: new Date(time), hash: Buffer.from([height]), proposerAddress: "P", txCount: 1 });
      await db.insert(Transactions).values({ height, index: 0, hash: Buffer.from([height]), code, gasUsed: 1, gasWanted: 1, fee: [] });
      await db.insert(Messages).values({ height, txIndex: 0, index: 0, typeId: messageType.id, body: { validatorAddress: LATE_VALIDATOR } });
    };
    await insertCreation({ height: 100, time: "2026-06-15T00:00:00Z" });

    return { service: new ValidatorVotingRecordService(db, container.resolve(TYPE_REGISTRY)), insertCreation };
  }
});
