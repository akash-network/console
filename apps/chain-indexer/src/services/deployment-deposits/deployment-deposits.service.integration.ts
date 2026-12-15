import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, DailyPrices, DeploymentEvents, Deployments, IndexerState, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { DeploymentDepositsService } from "@src/services/deployment-deposits/deployment-deposits.service";

const OWNER = "akash1owner";
const OTHER_OWNER = "akash1other";
const CREATE = "/akash.deployment.v1beta4.MsgCreateDeployment";
const DEPOSIT = "/akash.escrow.v1.MsgAccountDeposit";
const LEGACY_DEPOSIT = "/akash.deployment.v1beta3.MsgDepositDeployment";
const EXEC = "/cosmos.authz.v1beta1.MsgExec";
const WINDOW = { from: new Date("2026-08-11T00:00:00Z"), to: new Date("2026-08-13T00:00:00Z"), limit: 100 };

describe(DeploymentDepositsService.name, () => {
  it("lists a deployment's create and top-ups oldest first, the create holding what the top-ups did not bring", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({ owners: [OWNER], dseq: "7", ...WINDOW });

    expect(deposits).toEqual([
      {
        owner: OWNER,
        dseq: "7",
        kind: "deployment_create",
        height: 10,
        datetime: "2026-08-11T00:01:00.000Z",
        txHash: "1000",
        denom: "uakt",
        amount: "5000000",
        microUsd: 2500000
      },
      {
        owner: OWNER,
        dseq: "7",
        kind: "top_up",
        height: 11,
        datetime: "2026-08-11T00:01:06.000Z",
        txHash: "1100",
        denom: "uakt",
        amount: "1000000",
        microUsd: 500000
      },
      {
        owner: OWNER,
        dseq: "7",
        kind: "top_up",
        height: 20,
        datetime: "2026-08-12T00:00:00.000Z",
        txHash: "2000",
        denom: "uakt",
        amount: "2000000",
        microUsd: 4000000
      }
    ]);
  });

  it("leaves a deposit sent through an authz exec in the create's share", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({ owners: [OWNER], dseq: "7", ...WINDOW });

    expect(deposits.map(deposit => deposit.txHash)).not.toContain("1200");
    expect(deposits.reduce((sum, deposit) => sum + Number(deposit.amount), 0)).toBe(8_000_000);
  });

  it("values uact and uusdc at par, any other denom at zero and uakt on a day without a price at zero", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({ owners: [OWNER, OTHER_OWNER], ...WINDOW });

    const microUsdByDseq = Object.fromEntries(
      deposits.filter(deposit => deposit.kind === "deployment_create").map(deposit => [deposit.dseq, deposit.microUsd])
    );
    expect(microUsdByDseq).toEqual({ "7": 2500000, "8": 300, "9": 400, "10": 0, "12": 250 });
    const onUnpricedDay = await service.list({
      owners: [OWNER],
      dseq: "11",
      from: new Date("2026-08-13T00:00:00Z"),
      to: new Date("2026-08-14T00:00:00Z"),
      limit: 100
    });
    expect(onUnpricedDay.deposits).toEqual([expect.objectContaining({ dseq: "11", denom: "uakt", amount: "600", microUsd: 0 })]);
  });

  it("reports a deployment a migration moved to another denom in the denom its deposits were made in", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({ owners: [OTHER_OWNER], dseq: "12", ...WINDOW });

    expect(deposits).toEqual([
      expect.objectContaining({ kind: "deployment_create", denom: "uakt", amount: "500", microUsd: 250 }),
      expect.objectContaining({ kind: "top_up", denom: "uakt", amount: "700", microUsd: 350 })
    ]);
  });

  it("keeps to the owners asked for", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({ owners: [OTHER_OWNER], ...WINDOW });

    expect(deposits.map(deposit => `${deposit.owner}/${deposit.dseq}`)).toEqual([
      `${OTHER_OWNER}/9`,
      `${OTHER_OWNER}/10`,
      `${OTHER_OWNER}/12`,
      `${OTHER_OWNER}/12`
    ]);
    expect(await service.list({ owners: ["akash1nobody"], ...WINDOW })).toEqual({ deposits: [], nextCursor: null });
  });

  it("includes the block at the start of the window and leaves out the one at its end", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({
      owners: [OWNER],
      dseq: "7",
      from: new Date("2026-08-11T00:01:06Z"),
      to: new Date("2026-08-12T00:00:00Z"),
      limit: 100
    });

    expect(deposits.map(deposit => deposit.height)).toEqual([11]);
  });

  it("takes the top-ups sent after the window off a create inside it", async () => {
    const { service } = await setup();

    const { deposits } = await service.list({
      owners: [OWNER],
      dseq: "7",
      from: new Date("2026-08-11T00:00:00Z"),
      to: new Date("2026-08-11T00:01:06Z"),
      limit: 100
    });

    expect(deposits.map(deposit => ({ kind: deposit.kind, height: deposit.height, amount: deposit.amount }))).toEqual([
      { kind: "deployment_create", height: 10, amount: "5000000" }
    ]);
  });

  it("lists a top-up made in the block its deployment closed in, when the window starts on that block", async () => {
    const { service, db } = await setup();
    await db.update(Deployments).set({ closedHeight: 11 }).where(eq(Deployments.dseq, "7"));

    const { deposits } = await service.list({
      owners: [OWNER],
      dseq: "7",
      from: new Date("2026-08-11T00:01:06Z"),
      to: new Date("2026-08-11T00:01:12Z"),
      limit: 100
    });

    expect(deposits.map(deposit => ({ kind: deposit.kind, height: deposit.height }))).toEqual([{ kind: "top_up", height: 11 }]);
  });

  it("leaves out a deployment that closed before the window", async () => {
    const { service, db } = await setup();
    await db.update(Deployments).set({ closedHeight: 10 }).where(eq(Deployments.dseq, "7"));

    const { deposits } = await service.list({
      owners: [OWNER],
      dseq: "7",
      from: new Date("2026-08-11T00:01:06Z"),
      to: new Date("2026-08-13T00:00:00Z"),
      limit: 100
    });

    expect(deposits).toEqual([]);
  });

  it("finds nothing in a window that starts after the newest block", async () => {
    const { service } = await setup();

    const page = await service.list({ owners: [OWNER, OTHER_OWNER], from: new Date("2026-08-13T00:00:01Z"), to: new Date("2026-08-20T00:00:00Z"), limit: 100 });

    expect(page).toEqual({ deposits: [], nextCursor: null });
  });

  it("pages through the deposits with the cursor of the page before, and ends on a null cursor", async () => {
    const { service } = await setup();
    const everything = await service.list({ owners: [OWNER, OTHER_OWNER], ...WINDOW });

    const firstPage = await service.list({ owners: [OWNER, OTHER_OWNER], ...WINDOW, limit: 3 });
    const secondPage = await service.list({ owners: [OWNER, OTHER_OWNER], ...WINDOW, limit: 3, after: firstPage.nextCursor ?? undefined });
    const lastPage = await service.list({ owners: [OWNER, OTHER_OWNER], ...WINDOW, limit: 3, after: secondPage.nextCursor ?? undefined });

    expect(everything.deposits).toHaveLength(8);
    expect(everything.nextCursor).toBeNull();
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(secondPage.nextCursor).toEqual(expect.any(String));
    expect(lastPage.nextCursor).toBeNull();
    expect([...firstPage.deposits, ...secondPage.deposits, ...lastPage.deposits]).toEqual(everything.deposits);
  });

  it("ends a page that holds exactly the deposits left on a null cursor", async () => {
    const { service } = await setup();

    const page = await service.list({ owners: [OWNER], dseq: "7", ...WINDOW, limit: 3 });

    expect(page.deposits).toHaveLength(3);
    expect(page.nextCursor).toBeNull();
  });

  describe("findTip", () => {
    it("returns the newest block", async () => {
      const { service } = await setup();

      expect(await service.findTip()).toEqual({ height: 30, datetime: "2026-08-13T00:00:00.000Z", rebuilding: false });
    });

    it("reports no rebuild while only other modules are replayed", async () => {
      const { service, db } = await setup();
      await db.insert(IndexerState).values([{ stream: "replay:staking", lastHeight: 10, updatedAt: new Date() }]);

      expect(await service.findTip()).toEqual({ height: 30, datetime: "2026-08-13T00:00:00.000Z", rebuilding: false });
    });

    it("returns the newest block a running replay of the deployment events has reached", async () => {
      const { service, db } = await setup();
      await db.insert(IndexerState).values([
        { stream: "replay:akash", lastHeight: 15, updatedAt: new Date() },
        { stream: "replay:staking", lastHeight: 10, updatedAt: new Date() },
        { stream: "sync", lastHeight: 30, updatedAt: new Date() }
      ]);

      expect(await service.findTip()).toEqual({ height: 12, datetime: "2026-08-11T00:01:12.000Z", rebuilding: true });
    });

    it("reports the rebuild from the first block while a replay has not committed its first batch", async () => {
      const { service, db } = await setup();
      await db.insert(IndexerState).values([{ stream: "replay:akash", lastHeight: 0, updatedAt: new Date() }]);

      expect(await service.findTip()).toEqual({ height: 10, datetime: "2026-08-11T00:01:00.000Z", rebuilding: true });
    });

    it("returns null while no block is indexed", async () => {
      const { service, db } = await setup();
      await db.delete(DeploymentEvents);
      await db.delete(Messages);
      await db.delete(Transactions);
      await db.delete(Blocks);

      expect(await service.findTip()).toBeNull();
    });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(DeploymentEvents);
    await db.delete(Messages);
    await db.delete(MessageTypes);
    await db.delete(Transactions);
    await db.delete(Blocks);
    await db.delete(Deployments);
    await db.delete(Accounts);
    await db.delete(DailyPrices);

    await db.insert(DailyPrices).values([
      { date: "2026-08-11", denom: "uakt", price: "0.5" },
      { date: "2026-08-12", denom: "uakt", price: "2" },
      { date: "2026-08-11", denom: "uact", price: "9" }
    ]);

    const [owner, otherOwner] = await db
      .insert(Accounts)
      .values([{ address: OWNER }, { address: OTHER_OWNER }])
      .returning();
    const [topped, inAct, inUsdc, inUnknownDenom, onUnpricedDay, migrated] = await db
      .insert(Deployments)
      .values([
        buildDeployment(owner.id, "7", "uakt", "8000000"),
        buildDeployment(owner.id, "8", "uact", "300"),
        buildDeployment(otherOwner.id, "9", "uusdc", "400"),
        buildDeployment(otherOwner.id, "10", "ibc/ABC", "500"),
        buildDeployment(owner.id, "11", "uakt", "600"),
        buildDeployment(otherOwner.id, "12", "uact", "2640")
      ])
      .returning();

    const blockTimes: [number, string][] = [
      [10, "2026-08-11T00:01:00Z"],
      [11, "2026-08-11T00:01:06Z"],
      [12, "2026-08-11T00:01:12Z"],
      [20, "2026-08-12T00:00:00Z"],
      [30, "2026-08-13T00:00:00Z"]
    ];
    await db.insert(Blocks).values(
      blockTimes.map(([height, datetime]) => ({
        height,
        datetime: new Date(datetime),
        hash: Buffer.from(`aa${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount: 1
      }))
    );

    const types = await db
      .insert(MessageTypes)
      .values([CREATE, DEPOSIT, LEGACY_DEPOSIT, EXEC].map(type => ({ type })))
      .returning();
    const typeId = (type: string) => types.find(row => row.type === type)!.id;
    const messages = [
      { height: 10, txIndex: 0, index: 0, type: CREATE, deployment: topped, event: "created" as const, details: { denom: "uakt", deposit: "1000000" } },
      { height: 10, txIndex: 1, index: 0, type: CREATE, deployment: inAct, event: "created" as const, details: { denom: "uact", deposit: "300" } },
      { height: 10, txIndex: 2, index: 0, type: CREATE, deployment: inUsdc, event: "created" as const, details: { denom: "uusdc", deposit: "400" } },
      { height: 10, txIndex: 3, index: 0, type: CREATE, deployment: inUnknownDenom, event: "created" as const, details: { denom: "ibc/ABC", deposit: "500" } },
      { height: 10, txIndex: 4, index: 0, type: CREATE, deployment: migrated, event: "created" as const, details: { denom: "uakt", deposit: "500" } },
      { height: 11, txIndex: 0, index: 0, type: DEPOSIT, deployment: topped, event: "deposited" as const, details: { denom: "uakt", amount: "1000000" } },
      { height: 11, txIndex: 1, index: 0, type: DEPOSIT, deployment: migrated, event: "deposited" as const, details: { denom: "uakt", amount: "700" } },
      { height: 12, txIndex: 0, index: 0, type: EXEC, deployment: topped, event: "deposited" as const, details: { denom: "uakt", amount: "4000000" } },
      {
        height: 20,
        txIndex: 0,
        index: 0,
        type: LEGACY_DEPOSIT,
        deployment: topped,
        event: "deposited" as const,
        details: { denom: "uakt", amount: "2000000" }
      },
      { height: 30, txIndex: 0, index: 0, type: CREATE, deployment: onUnpricedDay, event: "created" as const, details: { denom: "uakt", deposit: "600" } }
    ];
    await db.insert(Transactions).values(
      messages.map(({ height, txIndex }) => ({
        height,
        index: txIndex,
        hash: Buffer.from(`${height}0${txIndex}`, "hex"),
        code: 0,
        gasUsed: 1,
        gasWanted: 1,
        fee: []
      }))
    );
    await db.insert(Messages).values(messages.map(({ height, txIndex, index, type }) => ({ height, txIndex, index, typeId: typeId(type), body: null })));
    await db.insert(DeploymentEvents).values(
      messages.map(({ height, txIndex, index, deployment, event, details }) => ({
        deploymentId: deployment.id,
        height,
        ordinal: txIndex,
        txIndex,
        msgIndex: index,
        type: event,
        details
      }))
    );

    return { service: container.resolve(DeploymentDepositsService), db };
  }

  function buildDeployment(ownerAccountId: number, dseq: string, denom: string, deposit: string) {
    return {
      ownerAccountId,
      dseq,
      denom,
      deposit,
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
