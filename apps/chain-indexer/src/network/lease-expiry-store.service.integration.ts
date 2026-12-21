import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { decFromInt } from "@src/akash/dec";
import type { NetworkContribution } from "@src/akash/network-delta";
import { NetworkLeaseExpiries } from "@src/db/schema";
import { LeaseExpiryStore } from "@src/network/lease-expiry-store.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(LeaseExpiryStore.name, () => {
  it("takes the expiries in the half-open height range with their rates per denom and leaves the rest", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.addLater(
        tx,
        new Map([
          [100n, contribution({ leaseCount: 1, cpuUnits: 500, rates: { uakt: 3 } })],
          [101n, contribution({ leaseCount: 2, cpuUnits: 900, rates: { uusdc: 4, uact: 5 } })],
          [102n, contribution({ leaseCount: 1, cpuUnits: 100, rates: { uakt: 1 } })]
        ])
      )
    );

    const taken = await db.transaction(tx => store.takeDue(tx, 100, 101));

    expect(taken).toEqual(new Map([[101n, contribution({ leaseCount: 2, cpuUnits: 900, rates: { uusdc: 4, uact: 5 } })]]));
    expect(await remainingHeights(db)).toEqual(["100", "102"]);
  });

  it("adds adjustments onto existing heights and removes heights left without a lease", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.addLater(
        tx,
        new Map([
          [200n, contribution({ leaseCount: 2, cpuUnits: 1000, rates: { uakt: 6 } })],
          [300n, contribution({ leaseCount: 1, cpuUnits: 100, rates: { uakt: 1 } })]
        ])
      )
    );

    await db.transaction(tx =>
      store.addLater(
        tx,
        new Map([
          [200n, contribution({ leaseCount: -1, cpuUnits: -400, rates: { uakt: -2 } })],
          [300n, contribution({ leaseCount: -1, cpuUnits: -100, rates: { uakt: -1 } })]
        ])
      )
    );

    const taken = await db.transaction(tx => store.takeDue(tx, 0, 1_000));
    expect(taken).toEqual(new Map([[200n, contribution({ leaseCount: 1, cpuUnits: 600, rates: { uakt: 4 } })]]));
  });

  it("leaves a height without a lease alone when no adjustment touches it", async () => {
    const { store, db } = await setup();
    await db.insert(NetworkLeaseExpiries).values({ height: "400", leaseCount: 0 });

    await db.transaction(tx => store.addLater(tx, new Map([[500n, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })]])));

    expect(await remainingHeights(db)).toEqual(["400", "500"]);
  });

  it("writes nothing for an empty set of adjustments", async () => {
    const { store, db } = await setup();
    await db.transaction(tx => store.addLater(tx, new Map([[10n, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })]])));

    await db.transaction(tx => store.addLater(tx, new Map()));

    expect(await remainingHeights(db)).toEqual(["10"]);
  });

  it("replaces the whole schedule", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.addLater(
        tx,
        new Map([
          [50n, contribution({ leaseCount: 3, cpuUnits: 30, rates: { uakt: 9 } })],
          [60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uakt: 1 } })]
        ])
      )
    );

    await db.transaction(tx => store.replaceAll(tx, new Map([[60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uact: 2 } })]])));

    const taken = await db.transaction(tx => store.takeDue(tx, 0, 1_000));
    expect(taken).toEqual(new Map([[60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uact: 2 } })]]));
  });

  it("keeps heights beyond the bigint range exact", async () => {
    const { store, db } = await setup();
    const farHeight = 123_456_789_012_345_678_901_234n;
    await db.transaction(tx => store.addLater(tx, new Map([[farHeight, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })]])));

    const taken = await db.transaction(tx => store.takeDue(tx, 0, Number.MAX_SAFE_INTEGER));

    expect(taken.size).toBe(0);
    expect(await db.select({ height: NetworkLeaseExpiries.height }).from(NetworkLeaseExpiries)).toEqual([{ height: farHeight.toString() }]);
  });

  async function remainingHeights(db: ChainDatabase) {
    const rows = await db.select({ height: NetworkLeaseExpiries.height }).from(NetworkLeaseExpiries).orderBy(NetworkLeaseExpiries.height);
    return rows.map(row => row.height);
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkLeaseExpiries);
    return { store: new LeaseExpiryStore(), db };
  }

  function contribution(input: { leaseCount: number; cpuUnits: number; rates: Partial<Record<"uakt" | "uusdc" | "uact", number>> }): NetworkContribution {
    return {
      leaseCount: input.leaseCount,
      cpuUnits: input.cpuUnits,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      rateByDenom: new Map(Object.entries(input.rates).map(([denom, rate]) => [denom, decFromInt(rate)]))
    };
  }
});
