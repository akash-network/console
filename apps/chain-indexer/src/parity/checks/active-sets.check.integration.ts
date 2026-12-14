import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it, onTestFinished } from "vitest";

import { Accounts, DeploymentGroups, Deployments, Leases, Providers } from "@src/db/schema";
import { ActiveSetsCheck, DEPLOYMENTS_WHOSE_CLOSE_THE_CHAIN_DISCARDED } from "@src/parity/checks/active-sets.check";
import { createLegacyDatabase } from "@src/parity/legacy-db";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(ActiveSetsCheck.name, () => {
  it("passes when the active lease, leased deployment and provider counts agree at every height", async () => {
    const { check } = await setup({ legacyLeaseClosedHeight: 30 });

    const result = await check.run();

    expect(result).toEqual({ name: "active-sets", status: "pass", summary: "3 entity sets agree at heights 20, 40", mismatches: [] });
  });

  it("fails with the entity and height whose active count differs", async () => {
    const { check } = await setup({ legacyLeaseClosedHeight: null });

    const result = await check.run();

    expect(result.status).toBe("fail");
    expect(result.mismatches).toEqual([
      { subject: "deployments with an open lease@40", expected: 1, actual: 0 },
      { subject: "leases@40", expected: 1, actual: 0 }
    ]);
  });

  it("counts a deployment once however many of its leases are open, and not at all without a lease", async () => {
    const { check } = await setup({ legacyLeaseClosedHeight: 30, secondLeaseOpenFrom: 14 });

    const result = await check.run();

    expect(result).toEqual({ name: "active-sets", status: "pass", summary: "3 entity sets agree at heights 20, 40", mismatches: [] });
  });

  it("leaves out the leases of a deployment whose close the chain discarded, which the legacy indexer closed and the chain kept open", async () => {
    const { check } = await setup({ legacyLeaseClosedHeight: 30, leaseTheLegacyClosedOnADiscardedClose: true });

    const result = await check.run();

    expect(result).toEqual({ name: "active-sets", status: "pass", summary: "3 entity sets agree at heights 20, 40", mismatches: [] });
  });

  it("still compares the other leases of the owner of such a deployment", async () => {
    const { check } = await setup({ legacyLeaseClosedHeight: 30, leaseTheLegacyClosedOnADiscardedClose: true, otherLeaseOfThatOwnerOpenOnlyHere: true });

    const result = await check.run();

    expect(result.mismatches).toEqual([
      { subject: "deployments with an open lease@40", expected: 0, actual: 1 },
      { subject: "leases@40", expected: 0, actual: 1 }
    ]);
  });

  async function setup(input: {
    legacyLeaseClosedHeight: number | null;
    secondLeaseOpenFrom?: number;
    leaseTheLegacyClosedOnADiscardedClose?: boolean;
    otherLeaseOfThatOwnerOpenOnlyHere?: boolean;
  }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(Leases);
    await db.delete(DeploymentGroups);
    await db.delete(Deployments);
    await db.delete(Providers);
    await db.delete(Accounts);

    const [owner, provider] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }])
      .returning();
    const deploymentRow = {
      ownerAccountId: owner.id,
      dseq: "1",
      denom: "uakt",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 10,
      createdHeight: 10,
      createdAt: new Date(),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
    const [deployment] = await db.insert(Deployments).values(deploymentRow).returning();
    const [group] = await db.insert(DeploymentGroups).values({ deploymentId: deployment.id, gseq: 1 }).returning();
    const lease = {
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      gseq: 1,
      oseq: 1,
      providerAccountId: provider.id,
      price: "1",
      denom: "uakt",
      predictedClosedHeight: "0",
      createdHeight: 12,
      createdAt: new Date(),
      closedHeight: 30,
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
    await db.insert(Leases).values(lease);
    if (input.secondLeaseOpenFrom !== undefined) {
      await db.insert(Leases).values({ ...lease, oseq: 2, createdHeight: input.secondLeaseOpenFrom, closedHeight: null });
      await db.insert(Deployments).values({ ...deploymentRow, dseq: "2" });
    }
    await db.insert(Providers).values({ ownerAccountId: provider.id, hostUri: "https://p", attributes: [], lastProcessedHeight: 5, createdHeight: 5 });

    await db.execute(sql`DROP TABLE IF EXISTS public.lease`);
    await db.execute(sql`DROP TABLE IF EXISTS public.provider`);
    await db.execute(
      sql`CREATE TABLE public.lease ("deploymentId" integer NOT NULL, owner varchar NOT NULL, dseq varchar NOT NULL, "createdHeight" integer NOT NULL, "closedHeight" integer)`
    );
    await db.execute(sql`CREATE TABLE public.provider ("createdHeight" integer NOT NULL, "deletedHeight" integer)`);
    await db.execute(sql`INSERT INTO public.lease VALUES (7, 'akash1owner', '1', 12, ${input.legacyLeaseClosedHeight})`);
    if (input.secondLeaseOpenFrom !== undefined) {
      await db.execute(sql`INSERT INTO public.lease VALUES (7, 'akash1owner', '1', ${input.secondLeaseOpenFrom}, NULL)`);
    }
    if (input.leaseTheLegacyClosedOnADiscardedClose) {
      const [discardedCloseOwner, discardedCloseDseq] = DEPLOYMENTS_WHOSE_CLOSE_THE_CHAIN_DISCARDED[0].split("/");
      const [thatOwner] = await db.insert(Accounts).values({ address: discardedCloseOwner }).returning();
      const [keptOpenByTheChain] = await db
        .insert(Deployments)
        .values({ ...deploymentRow, ownerAccountId: thatOwner.id, dseq: discardedCloseDseq })
        .returning();
      await db.insert(Leases).values({ ...lease, deploymentId: keptOpenByTheChain.id, closedHeight: null });
      await db.execute(sql`INSERT INTO public.lease VALUES (8, ${discardedCloseOwner}, ${discardedCloseDseq}, 12, 30)`);

      if (input.otherLeaseOfThatOwnerOpenOnlyHere) {
        const [otherDeployment] = await db
          .insert(Deployments)
          .values({ ...deploymentRow, ownerAccountId: thatOwner.id, dseq: "999" })
          .returning();
        await db.insert(Leases).values({ ...lease, deploymentId: otherDeployment.id, closedHeight: null });
        await db.execute(sql`INSERT INTO public.lease VALUES (9, ${discardedCloseOwner}, '999', 12, 30)`);
      }
    }
    await db.execute(sql`INSERT INTO public.provider VALUES (5, NULL)`);

    const legacy = createLegacyDatabase(process.env.POSTGRES_DB_URI!);
    onTestFinished(() => legacy.end());
    const check = new ActiveSetsCheck(db, legacy, [20, 40]);
    return { check };
  }
});
