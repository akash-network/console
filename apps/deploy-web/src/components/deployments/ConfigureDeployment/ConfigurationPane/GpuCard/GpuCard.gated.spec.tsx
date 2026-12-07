import type { PropsWithChildren } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AvailableGpuVendor } from "@src/queries/usePlacementOptions";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { GpuVendor } from "@src/types/gpu";
import { defaultServiceWithPlacement } from "@src/utils/sdl/data";
import { DEPENDENCIES, GpuCard } from "./GpuCard";

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const GPU_VENDORS: GpuVendor[] = [
  {
    name: "nvidia",
    models: [
      { name: "h100", memory: ["80Gi"], interface: ["sxm"] },
      { name: "t4", memory: ["16Gi"], interface: ["pcie"] }
    ]
  }
];

/**
 * The trial-gate cases live in their own spec so they run in a fresh jsdom — see the note in
 * GpuCard.spec: the sibling file's many Radix Select interactions leak under jsdom and make every
 * later render progressively slower. Isolating these keeps them fast and deterministic.
 */
describe("GpuCard trial gate", () => {
  it("locks a blocked model option while keeping allowed ones selectable", async () => {
    const user = setup({ isBlockedModel: (_vendor, model) => model === "h100" });

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));

    expect(await screen.findByRole("option", { name: /h100/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: /t4/ })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("calls onUnlock from the unlock CTA when the vendor has a blocked model", () => {
    const onUnlock = vi.fn();
    setup({ isBlockedModel: (_vendor, model) => model === "h100", onUnlock });

    fireEvent.click(screen.getByRole("button", { name: /unlock high-end gpus/i }));

    expect(onUnlock).toHaveBeenCalledTimes(1);
  });

  it("shows no unlock CTA when no model is blocked", () => {
    setup({});

    expect(screen.queryByRole("button", { name: /unlock/i })).not.toBeInTheDocument();
  });

  it("locks the 'Any GPU' option when the empty model is blocked for the trial", async () => {
    const user = setup({ isBlockedModel: (_vendor, model) => model === "" || model === "h100" });

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));

    expect(await screen.findByRole("option", { name: /any gpu/i })).toHaveAttribute("aria-disabled", "true");
  });

  it("keeps the 'Any GPU' option selectable when nothing is blocked", async () => {
    const user = setup({});

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));

    expect(await screen.findByRole("option", { name: /any gpu/i })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("keeps a blocked model visible and locked when it is the only one available", async () => {
    const user = setup({ isBlockedModel: (_vendor, model) => model === "h100", availableGpus: [{ vendor: "nvidia", models: [availableModel("h100")] }] });

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));
    const unavailable = within(await screen.findByRole("group", { name: "Others" }));

    expect(screen.getByRole("option", { name: /h100/ })).toHaveAttribute("aria-disabled", "true");
    expect(unavailable.getByRole("option", { name: "NVIDIA t4" })).toHaveAttribute("aria-disabled", "true");
  });

  it("keeps a blocked model's lock alongside its counts", async () => {
    const user = setup({
      isBlockedModel: (_vendor, model) => model === "h100",
      availableGpus: [{ vendor: "nvidia", models: [availableModel("h100", 2), availableModel("t4")] }]
    });

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));
    const blockedOption = await screen.findByRole("option", { name: /h100/ });

    expect(blockedOption).toHaveAttribute("aria-disabled", "true");
    expect(blockedOption).toHaveAccessibleDescription("2 free GPUs on 2 providers");
    expect(within(blockedOption).getByLabelText("Requires credits")).toBeInTheDocument();
  });

  it("locks blocked models in the first model picker before any GPU entry exists", async () => {
    const user = setup({ isBlockedModel: (_vendor, model) => model === "" || model === "h100", withoutGpuEntry: true });

    await user.click(screen.getByRole("combobox", { name: "GPU model" }));

    expect(await screen.findByRole("option", { name: /any gpu/i })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: /h100/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: /t4/ })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("offers the unlock CTA before any GPU entry exists when the vendor has a blocked model", () => {
    const onUnlock = vi.fn();
    setup({ isBlockedModel: (_vendor, model) => model === "h100", onUnlock, withoutGpuEntry: true });

    fireEvent.click(screen.getByRole("button", { name: /unlock high-end gpus/i }));

    expect(onUnlock).toHaveBeenCalledTimes(1);
  });

  it("shows no unlock CTA when the only blocked model is one nobody offers", () => {
    setup({ isBlockedModel: (_vendor, model) => model === "h100", availableGpus: [{ vendor: "nvidia", models: [availableModel("t4")] }] });

    expect(screen.queryByRole("button", { name: /unlock/i })).not.toBeInTheDocument();
  });

  function availableModel(name: string, providerCount = 1): AvailableGpuVendor["models"][number] {
    return { name, memory: ["80Gi"], interface: ["sxm"], providerCount, availableUnits: providerCount, maxNodeFreeUnits: 1, variants: [] };
  }

  function setup(input: {
    isBlockedModel?: (vendor?: string | null, model?: string | null) => boolean;
    onUnlock?: () => void;
    availableGpus?: AvailableGpuVendor[];
    withoutGpuEntry?: boolean;
  }) {
    const values = defaultServiceWithPlacement({
      profile: {
        cpu: 0.5,
        gpu: input.withoutGpuEntry ? 0 : 1,
        gpuModels: input.withoutGpuEntry ? [] : [{ vendor: "nvidia", name: "", memory: "", interface: "" }],
        hasGpu: !input.withoutGpuEntry,
        ram: 256,
        ramUnit: "Mi",
        storage: [{ size: 1, unit: "Gi", isPersistent: false, type: "beta2" }]
      }
    });

    const useGpuModels: typeof DEPENDENCIES.useGpuModels = () => {
      const result = mock<ReturnType<typeof DEPENDENCIES.useGpuModels>>({ isLoading: false, isError: false } as Partial<
        ReturnType<typeof DEPENDENCIES.useGpuModels>
      >);
      result.data = GPU_VENDORS;
      return result;
    };
    const useFieldError: typeof DEPENDENCIES.useFieldError = () => ({ error: undefined });
    const useNotifyMe: typeof DEPENDENCIES.useNotifyMe = () => mock<ReturnType<typeof DEPENDENCIES.useNotifyMe>>({ isEnabled: false });

    const placementOptionsQuery = Object.assign(mock<ReturnType<typeof DEPENDENCIES.usePlacementOptions>>(), {
      data: input.availableGpus && { regions: [], gpus: input.availableGpus }
    });
    const usePlacementOptions: typeof DEPENDENCIES.usePlacementOptions = () => placementOptionsQuery;
    const useScreenedGpuModelCounts: typeof DEPENDENCIES.useScreenedGpuModelCounts = (_serviceIndex, models) =>
      models.map(model => {
        const offered = input.availableGpus?.flatMap(vendor => vendor.models).find(candidate => candidate.name === model.name);
        return { count: offered?.providerCount ?? 0, gpuCount: offered?.availableUnits ?? 0, isLoading: false };
      });

    const useScreenedNoGpuCount: typeof DEPENDENCIES.useScreenedNoGpuCount = () => null;

    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values, mode: "onChange" });
      return <FormProvider {...form}>{children}</FormProvider>;
    };

    render(
      <Wrapper>
        <GpuCard
          serviceIndex={0}
          isBlockedModel={input.isBlockedModel}
          onUnlock={input.onUnlock}
          dependencies={{ ...DEPENDENCIES, useGpuModels, useFieldError, useNotifyMe, usePlacementOptions, useScreenedGpuModelCounts, useScreenedNoGpuCount }}
        />
      </Wrapper>
    );

    return userEvent.setup();
  }
});
