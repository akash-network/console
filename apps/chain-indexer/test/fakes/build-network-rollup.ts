import type { NetworkRollups } from "@src/db/schema";

/** A closed day of a network without leases or providers. */
export function buildNetworkRollup(
  input: Pick<typeof NetworkRollups.$inferInsert, "date" | "closeHeight"> & Partial<typeof NetworkRollups.$inferInsert>
): typeof NetworkRollups.$inferInsert {
  return {
    closeAt: new Date(`${input.date}T23:59:59Z`),
    activeLeaseCount: 0,
    totalLeaseCount: 0,
    dailyLeaseCount: 0,
    activeProviderCount: 0,
    activeCpuUnits: 0,
    activeGpuUnits: 0,
    activeMemoryBytes: 0,
    activeEphemeralStorageBytes: 0,
    activePersistentStorageBytes: 0,
    totalUaktSpent: "0",
    totalUusdcSpent: "0",
    totalUactSpent: "0",
    dailyUaktSpent: "0",
    dailyUusdcSpent: "0",
    dailyUactSpent: "0",
    ...input
  };
}
