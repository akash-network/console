import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { WalletBalance } from "@src/hooks/useWalletBalance";
import type { DEPENDENCIES } from "./useHeldTrialCredit";
import { useHeldTrialCredit } from "./useHeldTrialCredit";

import { renderHook } from "@testing-library/react";

describe(useHeldTrialCredit.name, () => {
  it("reports what the open deployments of a trial hold", () => {
    const { result } = setup({ escrowUsd: 0.98 });

    expect(result.current).toBe(0.98);
  });

  it.each([0, 0.004])("reports nothing held when open deployments hold %s, which displays as nothing", escrowUsd => {
    const { result } = setup({ escrowUsd });

    expect(result.current).toBeUndefined();
  });

  it("reports nothing held while the balance is still loading", () => {
    const { result } = setup({ escrowUsd: null });

    expect(result.current).toBeUndefined();
  });

  it("reports nothing held once the trial has ended", () => {
    const { result } = setup({ escrowUsd: 0.98, isTrialExpired: true });

    expect(result.current).toBeUndefined();
  });

  it("reports nothing held for an account that is not on the trial", () => {
    const { result } = setup({ escrowUsd: 0.98, isTrialing: false });

    expect(result.current).toBeUndefined();
  });

  function setup(input: { escrowUsd: number | null; isTrialing?: boolean; isTrialExpired?: boolean }) {
    const dependencies: typeof DEPENDENCIES = {
      useTrialStatus: () =>
        mock<ReturnType<typeof DEPENDENCIES.useTrialStatus>>({ isTrialing: input.isTrialing ?? true, isExpired: input.isTrialExpired ?? false }),
      useWalletBalance: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useWalletBalance>>(), {
          balance: input.escrowUsd === null ? null : mock<WalletBalance>({ totalDeploymentEscrowUSD: input.escrowUsd })
        })
    };

    return renderHook(() => useHeldTrialCredit({ dependencies }));
  }
});
