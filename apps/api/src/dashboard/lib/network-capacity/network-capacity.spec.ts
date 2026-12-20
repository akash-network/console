import { describe, expect, it } from "vitest";

import { fromInventoryNetworkCapacity } from "./network-capacity";

describe(fromInventoryNetworkCapacity.name, () => {
  it("keeps the legacy shape and key order and drops the node count", () => {
    const capacity = fromInventoryNetworkCapacity({
      nodeCount: 450,
      activeProviderCount: 80,
      resources: {
        storage: {
          total: { total: 36, available: 33, pending: 32, active: 31 },
          persistent: { total: 26, available: 23, pending: 22, active: 21 },
          ephemeral: { total: 16, available: 13, pending: 12, active: 11 }
        },
        memory: { total: 6, available: 3, pending: 2, active: 1 },
        gpu: { total: 9, available: 4, pending: 3, active: 2 },
        cpu: { total: 12, available: 5, pending: 4, active: 3 }
      }
    });

    expect(JSON.stringify(capacity)).toBe(
      JSON.stringify({
        resources: {
          cpu: { active: 3, pending: 4, available: 5, total: 12 },
          gpu: { active: 2, pending: 3, available: 4, total: 9 },
          memory: { active: 1, pending: 2, available: 3, total: 6 },
          storage: {
            ephemeral: { active: 11, pending: 12, available: 13, total: 16 },
            persistent: { active: 21, pending: 22, available: 23, total: 26 },
            total: { active: 31, pending: 32, available: 33, total: 36 }
          }
        },
        activeProviderCount: 80
      })
    );
  });
});
