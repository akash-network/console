import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { LeasesClosedHeightReconciler } from "@src/akash/leases-closed-height-reconciler.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

describe(LeasesClosedHeightReconciler.name, () => {
  it("warns with the number of deployments it repaired", async () => {
    const { reconciler, logger } = setup({ repaired: 3 });

    expect(await reconciler.reconcile()).toBe(3);
    expect(logger.warn).toHaveBeenCalledWith({ event: "LEASES_CLOSED_HEIGHT_REPAIRED", deployments: 3 });
  });

  it("stays quiet when every deployment already agrees with its leases", async () => {
    const { reconciler, logger } = setup({ repaired: 0 });

    expect(await reconciler.reconcile()).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  function setup(input: { repaired: number }) {
    const db = mock<ChainDatabase>();
    db.execute.mockResolvedValue(mock<Awaited<ReturnType<ChainDatabase["execute"]>>>({ count: input.repaired }));
    const logger = mock<LoggerService>();
    return { reconciler: new LeasesClosedHeightReconciler(db, logger), logger };
  }
});
