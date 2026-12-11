import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { decFromInt } from "@src/akash/dec";
import type { NetworkContribution } from "@src/akash/network-delta";
import { NetworkLeaseExpiries } from "@src/db/schema";
import { LeaseExpiryStore } from "@src/network/lease-expiry-store.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe(LeaseExpiryStore.name, () => {
  it("loads the expiries in the half-open height range with their rates per denom", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.save(
        tx,
        0,
        0,
        new Map([
          [100n, contribution({ leaseCount: 1, cpuUnits: 500, rates: { uakt: 3 } })],
          [101n, contribution({ leaseCount: 2, cpuUnits: 900, rates: { uusdc: 4, uact: 5 } })],
          [102n, contribution({ leaseCount: 1, cpuUnits: 100, rates: { uakt: 1 } })]
        ])
      )
    );

    const loaded = await db.transaction(tx => store.load(tx, 100, 101));

    expect(loaded).toEqual(new Map([[101n, contribution({ leaseCount: 2, cpuUnits: 900, rates: { uusdc: 4, uact: 5 } })]]));
  });

  it("adds adjustments onto existing heights and removes heights left without a lease", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.save(
        tx,
        0,
        0,
        new Map([
          [200n, contribution({ leaseCount: 2, cpuUnits: 1000, rates: { uakt: 6 } })],
          [300n, contribution({ leaseCount: 1, cpuUnits: 100, rates: { uakt: 1 } })]
        ])
      )
    );

    await db.transaction(tx =>
      store.save(
        tx,
        0,
        0,
        new Map([
          [200n, contribution({ leaseCount: -1, cpuUnits: -400, rates: { uakt: -2 } })],
          [300n, contribution({ leaseCount: -1, cpuUnits: -100, rates: { uakt: -1 } })]
        ])
      )
    );

    const loaded = await db.transaction(tx => store.load(tx, 0, 1_000));
    expect(loaded).toEqual(new Map([[200n, contribution({ leaseCount: 1, cpuUnits: 600, rates: { uakt: 4 } })]]));
  });

  it("deletes the rows of the heights just aggregated", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.save(
        tx,
        0,
        0,
        new Map([
          [10n, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })],
          [11n, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })],
          [12n, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })]
        ])
      )
    );

    await db.transaction(tx => store.save(tx, 10, 11, new Map()));

    const remaining = await db.select({ height: NetworkLeaseExpiries.height }).from(NetworkLeaseExpiries).orderBy(NetworkLeaseExpiries.height);
    expect(remaining).toEqual([{ height: "10" }, { height: "12" }]);
  });

  it("replaces the whole schedule", async () => {
    const { store, db } = await setup();
    await db.transaction(tx =>
      store.save(
        tx,
        0,
        0,
        new Map([
          [50n, contribution({ leaseCount: 3, cpuUnits: 30, rates: { uakt: 9 } })],
          [60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uakt: 1 } })]
        ])
      )
    );

    await db.transaction(tx => store.replaceAll(tx, new Map([[60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uact: 2 } })]])));

    const loaded = await db.transaction(tx => store.load(tx, 0, 1_000));
    expect(loaded).toEqual(new Map([[60n, contribution({ leaseCount: 1, cpuUnits: 10, rates: { uact: 2 } })]]));
  });

  it("keeps heights beyond the bigint range exact", async () => {
    const { store, db } = await setup();
    const farHeight = 123_456_789_012_345_678_901_234n;
    await db.transaction(tx => store.save(tx, 0, 0, new Map([[farHeight, contribution({ leaseCount: 1, cpuUnits: 1, rates: { uakt: 1 } })]])));

    const loaded = await db.transaction(tx => store.load(tx, 0, Number.MAX_SAFE_INTEGER));

    expect(loaded.size).toBe(0);
    expect(await db.select({ height: NetworkLeaseExpiries.height }).from(NetworkLeaseExpiries)).toEqual([{ height: farHeight.toString() }]);
  });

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
