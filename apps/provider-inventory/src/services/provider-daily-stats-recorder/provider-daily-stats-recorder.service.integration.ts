import "@src/providers";

import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { MAX_INT64 } from "@src/domain/resource-pair/resource-pair";
import { providerDailyStats } from "@src/model-schemas/provider-daily-stats/provider-daily-stats.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import type { ClusterState, NodeState } from "@src/types/inventory";
import { ProviderDailyStatsRecorderService } from "./provider-daily-stats-recorder.service";

describe(ProviderDailyStatsRecorderService.name, () => {
  describe("recordToday", () => {
    it("records every live provider even when another one reports values its columns cannot hold", async () => {
      const { recorder, db } = setup();
      await seedLiveProvider(db, "akash1normal", { leaseCount: 3, nodes: [createNode(4000n)] });
      await seedLiveProvider(db, "akash1huge", { nodes: [createNode(10n ** 30n)] });
      await seedLiveProvider(db, "akash1manyleases", { leaseCount: 2 ** 32 - 1 });
      await seedLiveProvider(db, "akash1largest", { nodes: [createNode(MAX_INT64)] });

      await recorder.recordToday();

      const rows = await db.select({ owner: providerDailyStats.owner, availableMemory: providerDailyStats.availableMemory }).from(providerDailyStats);
      expect(rows.toSorted((a, b) => a.owner.localeCompare(b.owner))).toEqual([
        { owner: "akash1largest", availableMemory: MAX_INT64 },
        { owner: "akash1normal", availableMemory: 4000n }
      ]);
    });
  });

  function setup() {
    return {
      recorder: container.resolve(ProviderDailyStatsRecorderService),
      db: container.resolve<PostgresJsDatabase>(DRIZZLE_DB)
    };
  }
});

async function seedLiveProvider(db: PostgresJsDatabase, owner: string, inventory: ClusterState): Promise<void> {
  await db.insert(providerInventory).values({ owner, hostUri: `https://${owner}:8443`, isOnline: true, isOnlineSince: new Date(), inventory });
}

function createNode(freeMemory: bigint): NodeState {
  return {
    name: "node",
    cpu: { allocatable: 0, allocated: 0 },
    memory: { allocatable: freeMemory, allocated: 0 },
    ephemeralStorage: { allocatable: 0, allocated: 0 },
    gpu: { quantity: { allocatable: 0, allocated: 0 }, info: [] },
    storageClasses: [],
    cpus: []
  };
}
