import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, DeploymentEvents, Deployments, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { DeploymentMessagesService } from "@src/services/deployment-messages/deployment-messages.service";

const OWNER = "akash1owner";
const CREATE = "/akash.deployment.v1beta4.MsgCreateDeployment";
const UPDATE = "/akash.deployment.v1beta4.MsgUpdateDeployment";
const CLOSE = "/akash.deployment.v1beta4.MsgCloseDeployment";
const DEPOSIT = "/akash.escrow.v1.MsgAccountDeposit";
const CREATE_BID = "/akash.market.v1beta5.MsgCreateBid";
const CREATE_LEASE = "/akash.market.v1beta5.MsgCreateLease";
const WITHDRAW = "/akash.market.v1beta5.MsgWithdrawLease";
const LEGACY_WITHDRAW = "/akash.market.v1beta2.MsgWithdrawLease";
const PAUSE_GROUP = "/akash.deployment.v1beta4.MsgPauseGroup";

describe(DeploymentMessagesService.name, () => {
  it("lists the messages behind a deployment's events newest first, once per message", async () => {
    const { service } = await setup();

    const messages = await service.list(OWNER, "7");

    expect(messages).toEqual([
      { height: 16, datetime: "2026-08-11T00:01:36.000Z", txHash: "1600", txIndex: 0, index: 0, type: CLOSE },
      { height: 15, datetime: "2026-08-11T00:01:30.000Z", txHash: "1500", txIndex: 0, index: 1, type: WITHDRAW },
      { height: 14, datetime: "2026-08-11T00:01:24.000Z", txHash: "1400", txIndex: 0, index: 0, type: DEPOSIT },
      { height: 12, datetime: "2026-08-11T00:01:12.000Z", txHash: "1200", txIndex: 0, index: 0, type: CREATE_LEASE },
      { height: 11, datetime: "2026-08-11T00:01:06.000Z", txHash: "1100", txIndex: 0, index: 0, type: CREATE_BID },
      { height: 10, datetime: "2026-08-11T00:01:00.000Z", txHash: "1000", txIndex: 0, index: 0, type: CREATE }
    ]);
  });

  it("leaves out a bid that never became a lease, an update, a legacy withdrawal and an event no message caused", async () => {
    const { service } = await setup();

    const messages = (await service.list(OWNER, "7")) ?? [];

    expect(messages.map(message => message.txHash)).not.toContain("1101");
    expect(messages.map(message => message.type)).not.toContain(UPDATE);
    expect(messages.map(message => message.type)).not.toContain(LEGACY_WITHDRAW);
    expect(messages.filter(message => message.height === 17)).toEqual([]);
  });

  it("leaves out a group message together with the lease closes it caused", async () => {
    const { service } = await setup();

    const messages = (await service.list(OWNER, "7")) ?? [];

    expect(messages.map(message => message.type)).not.toContain(PAUSE_GROUP);
    expect(messages.filter(message => message.height === 13)).toEqual([]);
  });

  it("keeps each deployment's messages apart", async () => {
    const { service } = await setup();

    expect(await service.list(OWNER, "8")).toEqual([{ height: 10, datetime: "2026-08-11T00:01:00.000Z", txHash: "1001", txIndex: 1, index: 0, type: CREATE }]);
  });

  it("returns null for a deployment that is not indexed", async () => {
    const { service } = await setup();

    expect(await service.list(OWNER, "99")).toBeNull();
    expect(await service.list("akash1nobody", "7")).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(DeploymentEvents);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Deployments);
    await db.delete(Accounts);

    const [owner] = await db.insert(Accounts).values({ address: OWNER }).returning();
    const [deployment, otherDeployment] = await db
      .insert(Deployments)
      .values(["7", "8"].map(dseq => buildDeployment(owner.id, dseq)))
      .returning();

    const heights = [10, 11, 12, 13, 14, 15, 16, 17];
    await db.insert(Blocks).values(
      heights.map(height => ({
        height,
        datetime: new Date(Date.parse("2026-08-11T00:00:00Z") + height * 6000),
        hash: Buffer.from(`aa${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );
    const transactions = [
      [10, 0],
      [10, 1],
      [11, 0],
      [11, 1],
      [12, 0],
      [13, 0],
      [13, 1],
      [14, 0],
      [15, 0],
      [16, 0]
    ];
    await db
      .insert(Transactions)
      .values(
        transactions.map(([height, index]) => ({ height, index, hash: Buffer.from(`${height}0${index}`, "hex"), code: 0, gasUsed: 1, gasWanted: 1, fee: [] }))
      );

    const typeUrls = [CREATE, UPDATE, CLOSE, DEPOSIT, CREATE_BID, CREATE_LEASE, WITHDRAW, LEGACY_WITHDRAW, PAUSE_GROUP];
    const types = await db
      .insert(MessageTypes)
      .values(typeUrls.map(type => ({ type })))
      .returning();
    const typeId = (type: string) => types.find(row => row.type === type)!.id;
    await db.insert(Messages).values([
      { height: 10, txIndex: 0, index: 0, typeId: typeId(CREATE), body: null },
      { height: 10, txIndex: 1, index: 0, typeId: typeId(CREATE), body: null },
      { height: 11, txIndex: 0, index: 0, typeId: typeId(CREATE_BID), body: null },
      { height: 11, txIndex: 1, index: 0, typeId: typeId(CREATE_BID), body: null },
      { height: 12, txIndex: 0, index: 0, typeId: typeId(CREATE_LEASE), body: null },
      { height: 13, txIndex: 0, index: 0, typeId: typeId(UPDATE), body: null },
      { height: 13, txIndex: 1, index: 0, typeId: typeId(PAUSE_GROUP), body: null },
      { height: 14, txIndex: 0, index: 0, typeId: typeId(DEPOSIT), body: null },
      { height: 15, txIndex: 0, index: 0, typeId: typeId(LEGACY_WITHDRAW), body: null },
      { height: 15, txIndex: 0, index: 1, typeId: typeId(WITHDRAW), body: null },
      { height: 16, txIndex: 0, index: 0, typeId: typeId(CLOSE), body: null }
    ]);

    const acceptedBid = { gseq: 1, oseq: 1, provider: "akash1winner" };
    await db.insert(DeploymentEvents).values([
      { deploymentId: deployment.id, height: 10, ordinal: 0, txIndex: 0, msgIndex: 0, type: "created" },
      { deploymentId: otherDeployment.id, height: 10, ordinal: 0, txIndex: 1, msgIndex: 0, type: "created" },
      { deploymentId: deployment.id, height: 11, ordinal: 0, txIndex: 0, msgIndex: 0, type: "bid_created", details: acceptedBid },
      {
        deploymentId: deployment.id,
        height: 11,
        ordinal: 1,
        txIndex: 1,
        msgIndex: 0,
        type: "bid_created",
        details: { ...acceptedBid, provider: "akash1loser" }
      },
      { deploymentId: deployment.id, height: 12, ordinal: 0, txIndex: 0, msgIndex: 0, type: "lease_created", details: acceptedBid },
      { deploymentId: deployment.id, height: 13, ordinal: 0, txIndex: 0, msgIndex: 0, type: "updated" },
      { deploymentId: deployment.id, height: 13, ordinal: 1, txIndex: 1, msgIndex: 0, type: "group_paused", details: { gseq: 1 } },
      { deploymentId: deployment.id, height: 13, ordinal: 2, txIndex: 1, msgIndex: 0, type: "lease_closed", details: acceptedBid },
      { deploymentId: deployment.id, height: 14, ordinal: 0, txIndex: 0, msgIndex: 0, type: "deposited" },
      { deploymentId: deployment.id, height: 15, ordinal: 0, txIndex: 0, msgIndex: 0, type: "lease_withdrawn" },
      { deploymentId: deployment.id, height: 15, ordinal: 1, txIndex: 0, msgIndex: 1, type: "lease_withdrawn" },
      { deploymentId: deployment.id, height: 16, ordinal: 0, txIndex: 0, msgIndex: 0, type: "bid_closed", details: acceptedBid },
      { deploymentId: deployment.id, height: 16, ordinal: 1, txIndex: 0, msgIndex: 0, type: "closed" },
      { deploymentId: deployment.id, height: 17, ordinal: 0, txIndex: null, msgIndex: null, type: "lease_closed" }
    ]);

    return { service: container.resolve(DeploymentMessagesService), db };
  }

  function buildDeployment(ownerAccountId: number, dseq: string) {
    return {
      ownerAccountId,
      dseq,
      denom: "uakt",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 10,
      createdHeight: 10,
      createdAt: new Date("2026-08-11T00:01:00Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }
});
