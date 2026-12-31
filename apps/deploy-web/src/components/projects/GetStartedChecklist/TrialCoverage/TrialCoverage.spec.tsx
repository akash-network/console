import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { DEPENDENCIES, TrialCoverage } from "./TrialCoverage";

import { render, screen, within } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

describe(TrialCoverage.name, () => {
  it("lists the credit, time, deployment length, app size and GPU limit of the trial", () => {
    setup({});

    expect(listedItems()).toEqual([
      "$10 of free credit",
      "7 days left",
      "Each deployment runs up to 24 hours",
      "Apps up to 4 CPU and 16 GiB of memory",
      "GPUs need credits"
    ]);
  });

  it("says one day is left in the singular", () => {
    setup({ daysLeft: 1 });

    expect(listedItems()).toContain("1 day left");
  });

  it("says only high-end GPUs need credits while the trial can still use the others", () => {
    setup({ isGpuLocked: false });

    expect(listedItems()).toContain("High-end GPUs need credits");
    expect(listedItems()).not.toContain("GPUs need credits");
  });

  it.each([
    { maxCpu: 4, maxMemoryGi: 0, size: "Apps up to 4 CPU" },
    { maxCpu: 0, maxMemoryGi: 16, size: "Apps up to 16 GiB of memory" }
  ])("names only the size cap that is on: $size", ({ maxCpu, maxMemoryGi, size }) => {
    setup({ maxCpu, maxMemoryGi });

    expect(listedItems()).toContain(size);
  });

  it("leaves out what it does not know yet and caps that are off", () => {
    setup({ creditUsd: null, daysLeft: null, maxCpu: 0, maxMemoryGi: 0 });

    expect(listedItems()).toEqual(["Each deployment runs up to 24 hours", "GPUs need credits"]);
  });

  function listedItems() {
    return within(screen.getByRole("list", { name: "Your free trial" }))
      .getAllByRole("listitem")
      .map(item => item.textContent);
  }

  function setup(input: { creditUsd?: number | null; daysLeft?: number | null; isGpuLocked?: boolean; maxCpu?: number; maxMemoryGi?: number }) {
    const creditUsd = input.creditUsd === undefined ? 10 : input.creditUsd;
    const dependencies = MockComponents(DEPENDENCIES, {
      useWalletBalance: () =>
        mock<ReturnType<typeof DEPENDENCIES.useWalletBalance>>({
          balance:
            creditUsd === null ? null : mock<NonNullable<ReturnType<typeof DEPENDENCIES.useWalletBalance>["balance"]>>({ totalDeploymentGrantsUSD: creditUsd })
        }),
      useTrialStatus: () =>
        mock<ReturnType<typeof DEPENDENCIES.useTrialStatus>>({ daysLeft: input.daysLeft === undefined ? 7 : input.daysLeft, deploymentDurationHours: 24 }),
      useTrialGate: () => mock<ReturnType<typeof DEPENDENCIES.useTrialGate>>({ isGpuLocked: input.isGpuLocked ?? true }),
      useServices: () =>
        mock<ReturnType<typeof DEPENDENCIES.useServices>>({
          publicConfig: {
            NEXT_PUBLIC_MANAGED_WALLET_TRIAL_MAX_CPU: input.maxCpu ?? 4,
            NEXT_PUBLIC_MANAGED_WALLET_TRIAL_MAX_MEMORY_GI: input.maxMemoryGi ?? 16
          }
        }),
      UsdValue: ({ value }: { value: number }) => <>${value}</>
    });

    render(<TrialCoverage dependencies={dependencies} />);
  }
});
