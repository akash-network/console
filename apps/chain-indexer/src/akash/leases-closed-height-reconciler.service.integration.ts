import { asc, sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { LeasesClosedHeightReconciler } from "@src/akash/leases-closed-height-reconciler.service";
import { Accounts, DeploymentGroups, Deployments, Leases } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(LeasesClosedHeightReconciler.name, () => {
  it("sets the last lease close on open deployments whose leases all closed and clears it where a lease is open", async () => {
    const { reconciler, db } = await setup();

    const repaired = await reconciler.reconcile();

    expect(repaired).toBe(2);
    expect(await leasesClosedHeights(db)).toEqual([
      { dseq: "1", closedHeight: null, leasesClosedHeight: 5 },
      { dseq: "2", closedHeight: null, leasesClosedHeight: null },
      { dseq: "3", closedHeight: null, leasesClosedHeight: 7 },
      { dseq: "4", closedHeight: 9, leasesClosedHeight: null },
      { dseq: "5", closedHeight: null, leasesClosedHeight: null }
    ]);
  });

  it("changes nothing once every open deployment agrees with its leases", async () => {
    const { reconciler } = await setup();
    await reconciler.reconcile();

    expect(await reconciler.reconcile()).toBe(0);
  });

  async function leasesClosedHeights(db: ChainDatabase) {
    return db
      .select({ dseq: Deployments.dseq, closedHeight: Deployments.closedHeight, leasesClosedHeight: Deployments.leasesClosedHeight })
      .from(Deployments)
      .orderBy(asc(Deployments.dseq));
  }

  function deployment(ownerAccountId: number, dseq: string, heights: { closedHeight: number | null; leasesClosedHeight: number | null }) {
    return {
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 1,
      createdHeight: 1,
      createdAt: new Date("2026-08-11T00:00:06Z"),
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      ...heights
    };
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    const [owner, provider] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }])
      .returning();

    const deployments = await db
      .insert(Deployments)
      .values([
        deployment(owner.id, "1", { closedHeight: null, leasesClosedHeight: null }),
        deployment(owner.id, "2", { closedHeight: null, leasesClosedHeight: 4 }),
        deployment(owner.id, "3", { closedHeight: null, leasesClosedHeight: 7 }),
        deployment(owner.id, "4", { closedHeight: 9, leasesClosedHeight: null }),
        deployment(owner.id, "5", { closedHeight: null, leasesClosedHeight: null })
      ])
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(row => ({ deploymentId: row.id, gseq: 1 })))
      .returning();
    const lease = (dseq: string, oseq: number, closedHeight: number | null) => {
      const deploymentId = deployments.find(row => row.dseq === dseq)!.id;
      return {
        deploymentId,
        deploymentGroupId: groups.find(group => group.deploymentId === deploymentId)!.id,
        gseq: 1,
        oseq,
        providerAccountId: provider.id,
        price: "1",
        denom: "uact",
        predictedClosedHeight: "100",
        createdHeight: 1,
        createdAt: new Date("2026-08-11T00:00:06Z"),
        closedHeight,
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      };
    };
    await db.insert(Leases).values([lease("1", 1, 3), lease("1", 2, 5), lease("2", 1, 4), lease("2", 2, null), lease("3", 1, 7), lease("4", 1, 8)]);

    return { reconciler: container.resolve(LeasesClosedHeightReconciler), db };
  }
});
