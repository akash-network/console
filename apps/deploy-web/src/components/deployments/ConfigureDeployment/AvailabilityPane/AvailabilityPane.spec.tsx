import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ScreenedProvider } from "@src/queries/useScreenedProviders";
import type { AccountStatus } from "@src/types/user";
import { defaultPlacement } from "@src/utils/sdl/data";
import type { BiddingAlternative } from "./NotBiddingNotice/NotBiddingNotice";
import type { GpuAvailability } from "./useGpuAvailability/useGpuAvailability";
import type { GpuQuantityAvailability } from "./useGpuQuantityAvailability/useGpuQuantityAvailability";
import type { GpuSelectionActions } from "./useGpuSelection/useGpuSelection";
import type { BlockedAction, DEPENDENCIES } from "./AvailabilityPane";
import { AvailabilityPane } from "./AvailabilityPane";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildScreenedProvider } from "@tests/seeders/screenedProvider";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";
import { ComponentMock } from "@tests/unit/mocks";

describe(AvailabilityPane.name, () => {
  it("counts the providers that can host the deployment out of the network's providers", () => {
    setup({ eligibleCount: 12, networkCount: 40 });

    expect(screen.getByText("providers can host your deployment").parentElement).toHaveTextContent(/^12\s*providers can host your deployment$/);
    expect(screen.getByText("40 providers on the network")).toBeInTheDocument();
    expect(screen.getByText("eligible")).toBeInTheDocument();
  });

  it("counts a single provider on the network", () => {
    setup({ networkCount: 1 });

    expect(screen.getByText("1 provider on the network")).toBeInTheDocument();
  });

  it("speaks of this placement and names it with its regions once the deployment has several", () => {
    setup({ eligibleCount: 1, placementCount: 2, regions: ["us-west", "eu-west"] });

    expect(screen.getByText("provider can host this placement")).toBeInTheDocument();
    expect(screen.getByText("gpu-pool · us-west, eu-west")).toBeInTheDocument();
  });

  it("names any region for a placement without one", () => {
    setup({ placementCount: 2 });

    expect(screen.getByText("gpu-pool · Any region")).toBeInTheDocument();
  });

  it("screens the active placement", () => {
    const { useScreenedProviders, useGpuAvailability } = setup({ regions: ["us-west"] });

    expect(useScreenedProviders).toHaveBeenCalledWith({ sdl: "the-sdl", placementName: "gpu-pool", regions: ["us-west"] });
    expect(useGpuAvailability).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", name: "gpu-pool" }));
  });

  it("shows a loading state while the first screening runs", () => {
    setup({ isLoading: true });

    expect(screen.getByRole("status")).toHaveTextContent("Checking providers…");
    expect(within(screen.getByRole("list", { name: "If you switch model" })).getAllByRole("listitem")[0]).toHaveTextContent("…");
  });

  it("marks the count as updating while a changed spec is screened", () => {
    setup({ isRefreshing: true });

    expect(screen.getByRole("status")).toHaveTextContent("Updating");
  });

  it("explains an invalid spec instead of counting providers", () => {
    setup({ isInvalid: true });

    expect(screen.getByText("No providers to show yet")).toBeInTheDocument();
    expect(screen.getByText("Settings to fix")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "If you switch model" })).not.toBeInTheDocument();
  });

  it("explains a failed screening instead of counting providers", () => {
    setup({ isError: true, eligibleCount: 0 });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't check providers right now.");
  });

  it("leaves the network total out until it is known", () => {
    setup({ networkCount: null });

    expect(screen.queryByText(/on the network/)).not.toBeInTheDocument();
  });

  it("lists the current GPU request with the live count, then the busiest models with their free gpus", () => {
    setup({ eligibleCount: 5 });

    const rows = gpuRows();
    expect(screen.getByRole("heading", { name: "GPU availability" })).toBeInTheDocument();
    expect(rows.map(labelOf)).toEqual(["No GPUCurrent", "RTX 4090", "H100"]);
    expect(rows.map(describeCounts)).toEqual(["5 providers", "36 free GPUs on 9 providers", "12 free GPUs on 4 providers"]);
    expect(rows.map(row => row.getAttribute("aria-current"))).toEqual(["true", null, null]);
  });

  it("adds up the free gpus of the providers that can host a requested gpu, and lists no gpu last", () => {
    setup({ eligibleCount: 3, gpusPerProvider: 2, networkCount: 20, gpuAvailability: { requestedLabel: "A100", requestsGpu: true, noGpuCount: 12 } });

    const rows = gpuRows();
    expect(rows.map(labelOf)).toEqual(["A100Current", "RTX 4090", "H100", "No GPU"]);
    expect(rows.map(describeCounts)).toEqual(["6 free GPUs on 3 providers", "36 free GPUs on 9 providers", "12 free GPUs on 4 providers", "12 providers"]);
  });

  it("shows the bare counts under provider and gpu column labels", () => {
    setup({ eligibleCount: 3, gpusPerProvider: 2, gpuAvailability: { requestedLabel: "A100", requestsGpu: true } });

    const [current] = gpuRows();
    const columnLabels = screen.getByText("GPUs").parentElement!;
    expect(within(columnLabels).getByText("Providers")).toBeInTheDocument();
    expect(within(columnLabels).getByText("If you switch model")).toBeInTheDocument();
    expect(within(current).getByText("3")).toBeInTheDocument();
    expect(within(current).getByText("6")).toBeInTheDocument();
  });

  it("leaves the free gpus of the current request out while screening does not count them", () => {
    setup({ eligibleCount: 3, gpusPerProvider: null, gpuAvailability: { requestedLabel: "A100", requestsGpu: true } });

    const [current] = gpuRows();
    expect(describeCounts(current)).toBe("3 providers");
    expect(within(current).getByText("–")).toBeInTheDocument();
  });

  it("marks the current counts as pending while the first screening runs", () => {
    setup({ isLoading: true, gpuAvailability: { requestedLabel: "A100", requestsGpu: true } });

    const [current] = gpuRows();
    expect(describeCounts(current)).toBe("Checking");
  });

  it("explains that every count keeps the rest of the configuration", () => {
    const { CustomTooltip } = setup({});

    expect(CustomTooltip).toHaveBeenCalledWith(
      expect.objectContaining({
        title:
          "Each row shows how many providers could host this configuration if you switched to that model and kept everything else the same, and how many of those GPUs they have free for it. Each quantity tile does the same for that number of GPUs. Pick a model or quantity to apply it."
      }),
      expect.anything()
    );
  });

  it("shows other models are being checked until the first of them is counted", () => {
    setup({ gpuAvailability: { isChecking: true, alternatives: [] } });

    expect(screen.getByRole("status")).toHaveTextContent("Checking other models…");
  });

  it("keeps the counted models in place of the check status while the rest are screened", () => {
    setup({ gpuAvailability: { isChecking: true } });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(gpuRows()).toHaveLength(3);
  });

  it("says no other model fits once none of them can host the configuration", () => {
    setup({ gpuAvailability: { alternatives: [], noOtherModelFits: true } });

    expect(screen.getByText("No other GPU model fits this configuration.")).toBeInTheDocument();
  });

  it("says nothing about other models while some of them fit", () => {
    setup({});

    expect(screen.queryByText("No other GPU model fits this configuration.")).not.toBeInTheDocument();
  });

  it("counts the providers at each gpu quantity of the current request and marks the current one", () => {
    const { useGpuQuantityAvailability } = setup({
      gpuAvailability: { requestedLabel: "H100", requestsGpu: true },
      gpuQuantities: [
        { gpuCount: 1, providerCount: 9, isCurrent: false },
        { gpuCount: 2, providerCount: 1, isCurrent: true },
        { gpuCount: 4, providerCount: 0, isCurrent: false },
        { gpuCount: 8, providerCount: null, isCurrent: false }
      ]
    });

    const tiles = within(screen.getByRole("list", { name: "Providers by quantity · H100" })).getAllByRole("listitem");
    expect(tiles.map(tile => tile.textContent)).toEqual(["1× GPU9 providers", "2× GPU1 provider", "4× GPU0 providers", "8× GPU…Checking"]);
    expect(tiles.map(tile => tile.getAttribute("aria-current"))).toEqual([null, "true", null, null]);
    expect(useGpuQuantityAvailability).toHaveBeenCalledWith(expect.objectContaining({ id: "p1", name: "gpu-pool" }));
  });

  it("leaves the quantities out while there is no gpu to count", () => {
    setup({ gpuQuantities: [] });

    expect(screen.queryByText(/Providers by quantity/)).not.toBeInTheDocument();
  });

  it("draws each gpu bar as a share of the network", () => {
    setup({ eligibleCount: 5, networkCount: 20 });

    expect(gpuRows().map(row => row.querySelector<HTMLElement>("[style]")?.style.width)).toEqual(["25%", "45%", "20%"]);
  });

  it("switches to another model from its row", async () => {
    const { gpuSelection, useGpuSelection } = setup({});

    const rtx4090 = screen.getByRole("button", { name: /^RTX 4090/ });
    await userEvent.click(rtx4090);

    expect(rtx4090).toHaveAccessibleDescription("Switch to RTX 4090");
    expect(gpuSelection.select).toHaveBeenCalledWith({ kind: "model", vendor: "nvidia", name: "rtx4090" });
    expect(useGpuSelection).toHaveBeenCalledWith("p1");
  });

  it("removes the gpu from the no gpu row", async () => {
    const { gpuSelection } = setup({ gpuAvailability: { requestedLabel: "A100", requestsGpu: true, noGpuCount: 12 } });

    const noGpu = screen.getByRole("button", { name: /^No GPU/ });
    await userEvent.click(noGpu);

    expect(noGpu).toHaveAccessibleDescription("Remove the GPU");
    expect(gpuSelection.select).toHaveBeenCalledWith({ kind: "no-gpu" });
  });

  it("offers no pick for the current request", () => {
    setup({ gpuAvailability: { requestedLabel: "A100", requestsGpu: true, noGpuCount: 12 } });

    expect(gpuRows().map(row => within(row).queryByRole("button") !== null)).toEqual([false, true, true, true]);
  });

  it("keeps a model the selection refuses read-only", () => {
    setup({ canSelect: selection => !(selection.kind === "model" && selection.name === "h100") });

    expect(screen.getByRole("button", { name: /^RTX 4090/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^H100/ })).not.toBeInTheDocument();
    expect(gpuRows()[2]).toHaveTextContent("H100");
  });

  it("sets the gpu quantity from its tile and offers no pick for the current one", async () => {
    const { gpuSelection } = setup({
      gpuAvailability: { requestedLabel: "H100", requestsGpu: true },
      gpuQuantities: [
        { gpuCount: 1, providerCount: 9, isCurrent: true },
        { gpuCount: 4, providerCount: 0, isCurrent: false }
      ]
    });

    const fourGpus = screen.getByRole("button", { name: /^4× GPU/ });
    await userEvent.click(fourGpus);

    expect(fourGpus).toHaveAccessibleDescription("Set GPU quantity to 4×");
    expect(gpuSelection.selectGpuCount).toHaveBeenCalledWith(4);
    expect(screen.queryByRole("button", { name: /^1× GPU/ })).not.toBeInTheDocument();
  });

  it("shows the gpu quantities without offering a pick while the selection refuses count changes", () => {
    setup({
      gpuAvailability: { requestedLabel: "H100", requestsGpu: true },
      gpuQuantities: [
        { gpuCount: 1, providerCount: 9, isCurrent: true },
        { gpuCount: 4, providerCount: 0, isCurrent: false }
      ],
      canSelectGpuCount: false
    });

    expect(screen.queryByRole("button", { name: /^4× GPU/ })).not.toBeInTheDocument();
    expect(screen.getByText("4× GPU")).toBeInTheDocument();
  });

  it("chooses a provider once the deployment is ready", async () => {
    const { onChooseProvider } = setup({ isReady: true });

    await userEvent.click(screen.getByRole("button", { name: "Choose a provider" }));

    expect(onChooseProvider).toHaveBeenCalled();
    expect(screen.queryByText(/Add a container image and hardware/)).not.toBeInTheDocument();
  });

  it("explains what is missing and still lets the choice point at the first problem", async () => {
    const { onChooseProvider } = setup({ isReady: false });

    await userEvent.click(screen.getByRole("button", { name: "Choose a provider" }));

    expect(screen.getByText("Add a container image and hardware to every service to deploy.")).toBeInTheDocument();
    expect(onChooseProvider).toHaveBeenCalled();
  });

  it("holds the provider choice back with the reason while something blocks it, and still reports the click", async () => {
    const { onChooseProvider } = setup({ isReady: true, blockedReason: "1 required field is empty" });
    const choose = screen.getByRole("button", { name: "Choose a provider" });

    expect(choose).toHaveAttribute("aria-disabled", "true");
    expect(choose).toHaveAccessibleDescription("Compare live bids yourself 1 required field is empty");
    expect(choose).toHaveClass("aria-[disabled='true']:pointer-events-auto");
    expect(choose).not.toHaveClass("aria-[disabled='true']:pointer-events-none");
    expect(screen.getByText("1 required field is empty")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reserve capacity" })).not.toHaveAttribute("aria-disabled");

    await userEvent.click(choose);

    expect(onChooseProvider).toHaveBeenCalled();
  });

  it("offers the way past a block beside its reason", async () => {
    const onAddKey = vi.fn();
    setup({ blockedReason: "Your VM needs an SSH key before you can choose a provider.", blockedAction: { label: "Add SSH key", onClick: onAddKey } });

    await userEvent.click(screen.getByRole("button", { name: "Add SSH key" }));

    expect(onAddKey).toHaveBeenCalledTimes(1);
  });

  it("offers no way past a block that has none", () => {
    setup({ blockedReason: "1 required field is empty" });

    expect(screen.queryByRole("button", { name: "Add SSH key" })).not.toBeInTheDocument();
  });

  it("offers the provider choice as before while nothing blocks it", () => {
    setup({ isReady: true });
    const choose = screen.getByRole("button", { name: "Choose a provider" });

    expect(choose).not.toHaveAttribute("aria-disabled");
    expect(choose).toHaveAccessibleDescription("Compare live bids yourself");
  });

  it("holds the provider choice but not the capacity request while a request is already being submitted", () => {
    setup({ isReady: true, isSubmitting: true });

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reserve capacity" })).toBeEnabled();
  });

  it("holds the provider choice but not the capacity request while no provider can host the configuration", () => {
    setup({ isReady: true, hasPlacementWithoutProviders: true });

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reserve capacity" })).toBeEnabled();
    expect(screen.getByText("No provider can host this configuration right now. Change the resources or widen the region.")).toBeInTheDocument();
  });

  it("says which placements no provider can host once the deployment has several", () => {
    setup({ isReady: true, placementCount: 2, hasPlacementWithoutProviders: true });

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeDisabled();
    expect(screen.getByText("No provider can host every placement right now. Change the resources or widen the region.")).toBeInTheDocument();
  });

  it("says nothing about hosting while every placement has a provider", () => {
    setup({ isReady: true, hasPlacementWithoutProviders: false });

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeEnabled();
    expect(screen.queryByText(/No provider can host/)).not.toBeInTheDocument();
  });

  it("warns about the listed providers that are not bidding and requests compute for unlikely bids from it", () => {
    const { NotBiddingNotice, onRequestComputeForUnlikelyBids } = setup({ eligibleCount: 4, notBiddingCount: 2 });

    expect(NotBiddingNotice).toHaveBeenCalledWith(
      { notBiddingCount: 2, providerCount: 4, biddingAlternative: undefined, onRequestCompute: onRequestComputeForUnlikelyBids },
      expect.anything()
    );
  });

  it("points the warning at the other model with the most bidding providers that the user may pick, and switches to it as a pick from the warning", () => {
    const { NotBiddingNotice, gpuSelection } = setup({
      eligibleCount: 1,
      notBiddingCount: 1,
      gpuAvailability: {
        biddingAlternatives: [
          { vendor: "nvidia", name: "h100", label: "H100", biddingProviderCount: 9 },
          { vendor: "nvidia", name: "rtx4090", label: "RTX 4090", biddingProviderCount: 4 },
          { vendor: "nvidia", name: "t4", label: "T4", biddingProviderCount: 2 }
        ]
      },
      canSelect: selection => selection.kind === "model" && selection.name !== "h100"
    });

    const { biddingAlternative } = NotBiddingNotice.mock.lastCall?.[0] as { biddingAlternative: BiddingAlternative };
    expect(biddingAlternative).toEqual({ label: "RTX 4090", biddingProviderCount: 4, onSwitch: expect.any(Function) });
    biddingAlternative.onSwitch();
    expect(gpuSelection.select).toHaveBeenCalledWith({ kind: "model", vendor: "nvidia", name: "rtx4090" }, "not_bidding_notice");
  });

  it("points the warning at no other model when the user may pick none of those getting bids", () => {
    const { NotBiddingNotice } = setup({
      eligibleCount: 1,
      notBiddingCount: 1,
      gpuAvailability: { biddingAlternatives: [{ vendor: "nvidia", name: "h100", label: "H100", biddingProviderCount: 9 }] },
      canSelect: () => false
    });

    expect(NotBiddingNotice).toHaveBeenCalledWith(expect.objectContaining({ biddingAlternative: undefined }), expect.anything());
  });

  it("warns about nothing when no listed provider is flagged, as against an API without the flag", () => {
    const { NotBiddingNotice } = setup({ eligibleCount: 4, notBiddingCount: 0 });

    expect(NotBiddingNotice).not.toHaveBeenCalled();
  });

  it.each([{ isLoading: true }, { isInvalid: true }])("warns about nothing while the providers are not known: %o", state => {
    const { NotBiddingNotice } = setup({ eligibleCount: 4, notBiddingCount: 4, ...state });

    expect(NotBiddingNotice).not.toHaveBeenCalled();
  });

  it("offers to reserve capacity beside the provider choice", async () => {
    const { onRequestCompute } = setup({});

    const [reserveCapacity, chooseProvider] = screen.getAllByRole("button").slice(-2);
    expect(chooseProvider).toHaveAccessibleName("Choose a provider");
    expect(reserveCapacity).toHaveAccessibleName("Reserve capacity");
    expect(reserveCapacity).toHaveAccessibleDescription("Get a quote");

    await userEvent.click(reserveCapacity);

    expect(onRequestCompute).toHaveBeenCalled();
  });

  it("offers to source the hardware when no provider can host the configuration", async () => {
    const { onRequestComputeForNoFit, onRequestCompute } = setup({ hasPlacementWithoutProviders: true, gpuAvailability: { requestsGpu: true } });

    const noFit = screen.getByRole("region", { name: "We can source this for you" });
    expect(noFit).toHaveTextContent("No provider can host this configuration right now.");
    expect(screen.queryByText(/Change the resources/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Request this hardware" }));

    expect(onRequestComputeForNoFit).toHaveBeenCalled();
    expect(onRequestCompute).not.toHaveBeenCalled();
  });

  it("says no provider can host every placement once the deployment has several", () => {
    setup({ hasPlacementWithoutProviders: true, placementCount: 2, gpuAvailability: { requestsGpu: true } });

    expect(screen.getByRole("region", { name: "We can source this for you" })).toHaveTextContent("No provider can host every placement right now.");
  });

  it("points at the resources instead of a GPU request when the configuration asks for no GPU", () => {
    setup({ hasPlacementWithoutProviders: true, gpuAvailability: { requestsGpu: false } });

    expect(screen.queryByRole("region", { name: "We can source this for you" })).not.toBeInTheDocument();
    expect(screen.getByText("No provider can host this configuration right now. Change the resources or widen the region.")).toBeInTheDocument();
  });

  it("hides the sourcing offer while a provider can host the configuration", () => {
    setup({ hasPlacementWithoutProviders: false, gpuAvailability: { requestsGpu: true } });

    expect(screen.queryByRole("region", { name: "We can source this for you" })).not.toBeInTheDocument();
  });

  describe("when gpu alerts are on", () => {
    const h100 = { vendor: "nvidia", model: "h100", memory: "80Gi", interface: "sxm", gpuCount: 8 } as const;

    it("offers notify me when the gpu is why nothing fits", async () => {
      const { notify } = setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, requestedLabel: "H100", notifiableGpu: h100, noGpuCount: 5 }
      });

      expect(screen.queryByRole("button", { name: "Request this hardware" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Notify me when available" }));

      expect(notify).toHaveBeenCalledWith(h100, "no_fit");
    });

    it("keeps reserve capacity as the secondary action", async () => {
      const { onRequestComputeForNoFit } = setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, notifiableGpu: h100, noGpuCount: 5 }
      });

      await userEvent.click(screen.getByRole("button", { name: "Need it guaranteed? Reserve capacity" }));

      expect(onRequestComputeForNoFit).toHaveBeenCalled();
    });

    it("shows the place in line instead of the button once already waiting", () => {
      setup({
        isAlertsEnabled: true,
        waitingPlace: 4,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, notifiableGpu: h100, noGpuCount: 5 }
      });

      expect(screen.getByText("Waiting · #4 in line")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Notify me when available" })).not.toBeInTheDocument();
    });

    it("offers to switch the count when already waiting for another number of gpus", async () => {
      const { notify } = setup({
        isAlertsEnabled: true,
        waitingPlace: 4,
        waitingGpuCount: 1,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, notifiableGpu: h100, noGpuCount: 5 }
      });

      expect(screen.getByText(/Waiting for 1×/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Switch to 8×" }));

      expect(notify).toHaveBeenCalledWith(h100, "no_fit");
    });

    it("leaves the cpu-only no-fit message unchanged", () => {
      setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: false, notifiableGpu: null }
      });

      expect(screen.queryByRole("button", { name: "Notify me when available" })).not.toBeInTheDocument();
      expect(screen.getByText("No provider can host this configuration right now. Change the resources or widen the region.")).toBeInTheDocument();
    });

    it("keeps today's message when the region is why nothing fits", () => {
      setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, noGpuCount: 0, notifiableGpu: h100 }
      });

      expect(screen.queryByRole("button", { name: "Notify me when available" })).not.toBeInTheDocument();
      expect(screen.getByRole("region", { name: "We can source this for you" })).toBeInTheDocument();
    });

    it("keeps today's message when another placement is the one that fails", () => {
      setup({
        isAlertsEnabled: true,
        placementCount: 2,
        hasPlacementWithoutProviders: true,
        eligibleCount: 3,
        gpuAvailability: { requestsGpu: true, noGpuCount: 5, notifiableGpu: h100 }
      });

      expect(screen.queryByRole("button", { name: "Notify me when available" })).not.toBeInTheDocument();
    });

    it("keeps the hint to lower a requirement or widen the region", () => {
      setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, noGpuCount: 5, notifiableGpu: h100 }
      });

      expect(screen.getByText("You can also lower a hardware requirement or widen the region.")).toBeInTheDocument();
    });

    it("keeps today's sourcing card for a gpu that cannot be waited for", () => {
      setup({
        isAlertsEnabled: true,
        hasPlacementWithoutProviders: true,
        eligibleCount: 0,
        gpuAvailability: { requestsGpu: true, notifiableGpu: null }
      });

      expect(screen.getByRole("region", { name: "We can source this for you" })).toBeInTheDocument();
    });
  });

  it("keeps today's sourcing card when gpu alerts are off", () => {
    setup({
      hasPlacementWithoutProviders: true,
      gpuAvailability: { requestsGpu: true, noGpuCount: 5, notifiableGpu: { vendor: "nvidia", model: "h100", gpuCount: 1 } }
    });

    expect(screen.queryByRole("button", { name: "Notify me when available" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request this hardware" })).toBeInTheDocument();
  });

  it("keeps a suspended user from choosing a provider", async () => {
    const { onChooseProvider } = setup({ accountStatus: "suspended" });

    await userEvent.click(screen.getByRole("button", { name: "Choose a provider" }));

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeDisabled();
    expect(onChooseProvider).not.toHaveBeenCalled();
  });

  function setup(input: {
    eligibleCount?: number;
    networkCount?: number | null;
    placementCount?: number;
    regions?: string[];
    isLoading?: boolean;
    isRefreshing?: boolean;
    isInvalid?: boolean;
    isError?: boolean;
    isReady?: boolean;
    isSubmitting?: boolean;
    gpusPerProvider?: number | null;
    hasPlacementWithoutProviders?: boolean;
    gpuAvailability?: Partial<GpuAvailability>;
    gpuQuantities?: GpuQuantityAvailability[];
    canSelect?: GpuSelectionActions["canSelect"];
    canSelectGpuCount?: boolean;
    notBiddingCount?: number;
    accountStatus?: AccountStatus;
    blockedReason?: string;
    blockedAction?: BlockedAction;
    isAlertsEnabled?: boolean;
    waitingPlace?: number;
    waitingGpuCount?: number;
  }) {
    const onChooseProvider = vi.fn();
    const onRequestCompute = vi.fn();
    const onRequestComputeForNoFit = vi.fn();
    const onRequestComputeForUnlikelyBids = vi.fn();
    const useScreenedProviders = vi.fn(() => ({
      providers: Array.from({ length: input.eligibleCount ?? 3 }, (_, index) => ({
        ...screenedProvider(input.gpusPerProvider === undefined ? 2 : input.gpusPerProvider),
        isNotBidding: index < (input.notBiddingCount ?? 0)
      })),
      isLoading: input.isLoading ?? false,
      isError: input.isError ?? false,
      isInvalid: input.isInvalid ?? false,
      isRefreshing: input.isRefreshing ?? false
    }));
    const useGpuAvailability = vi.fn(
      (): GpuAvailability => ({
        requestedLabel: "No GPU",
        requestsGpu: false,
        notifiableGpu: null,
        alternatives: [
          { key: "nvidia/rtx4090", vendor: "nvidia", name: "rtx4090", label: "RTX 4090", providerCount: 9, gpuCount: 36 },
          { key: "nvidia/h100", vendor: "nvidia", name: "h100", label: "H100", providerCount: 4, gpuCount: 12 }
        ],
        biddingAlternatives: [],
        noGpuCount: null,
        isChecking: false,
        noOtherModelFits: false,
        ...input.gpuAvailability
      })
    );
    const notify = vi.fn();
    const useNotifyMe: typeof DEPENDENCIES.useNotifyMe = () =>
      mock<ReturnType<typeof DEPENDENCIES.useNotifyMe>>({
        isEnabled: !!input.isAlertsEnabled,
        notify,
        findEntry: () =>
          input.waitingPlace
            ? mock<NonNullable<ReturnType<ReturnType<typeof DEPENDENCIES.useNotifyMe>["findEntry"]>>>({
                placeInLine: input.waitingPlace,
                gpuCount: input.waitingGpuCount ?? 8
              })
            : undefined,
        isPending: false
      });
    const useGpuQuantityAvailability = vi.fn((): GpuQuantityAvailability[] => input.gpuQuantities ?? []);
    const gpuSelection = mock<GpuSelectionActions>({ canSelect: input.canSelect ?? (() => true), canSelectGpuCount: input.canSelectGpuCount ?? true });
    const useGpuSelection = vi.fn(() => gpuSelection);
    const CustomTooltip = vi.fn(ComponentMock);
    const NotBiddingNotice = vi.fn(ComponentMock);
    const dependencies: typeof DEPENDENCIES = {
      useScreenedProviders,
      useNetworkProviderCount: () => ({ count: input.networkCount === undefined ? 20 : input.networkCount, isLoading: false }),
      useGpuAvailability,
      useGpuQuantityAvailability,
      useGpuSelection,
      CustomTooltip: CustomTooltip as never,
      InvalidSpecReasons: () => <p>Settings to fix</p>,
      NotBiddingNotice,
      useNotifyMe,
      AccountSpendGate: accountActionGatesFor(input.accountStatus ?? "active").AccountSpendGate
    };

    render(
      <AvailabilityPane
        sdl="the-sdl"
        placement={{ ...defaultPlacement({ name: "gpu-pool", regions: input.regions }), id: "p1" }}
        placementCount={input.placementCount ?? 1}
        isReady={input.isReady ?? true}
        isSubmitting={input.isSubmitting ?? false}
        hasPlacementWithoutProviders={input.hasPlacementWithoutProviders ?? false}
        onChooseProvider={onChooseProvider}
        onRequestCompute={onRequestCompute}
        onRequestComputeForUnlikelyBids={onRequestComputeForUnlikelyBids}
        onRequestComputeForNoFit={onRequestComputeForNoFit}
        blockedReason={input.blockedReason}
        blockedAction={input.blockedAction}
        dependencies={dependencies}
      />
    );

    return {
      onChooseProvider,
      onRequestCompute,
      onRequestComputeForUnlikelyBids,
      onRequestComputeForNoFit,
      notify,
      NotBiddingNotice,
      useScreenedProviders,
      useGpuAvailability,
      useGpuQuantityAvailability,
      gpuSelection,
      useGpuSelection,
      CustomTooltip
    };
  }
});

function gpuRows() {
  return within(screen.getByRole("list", { name: "If you switch model" })).getAllByRole("listitem");
}

function labelOf(row: HTMLElement) {
  return row.firstElementChild?.firstElementChild?.textContent;
}

function describeCounts(row: HTMLElement) {
  return within(row).getByText(/providers?$|^Checking$/).textContent;
}

function screenedProvider(availableGpus: number | null): ScreenedProvider {
  if (availableGpus !== null) return buildScreenedProvider({ availableGpus });
  const { availableGpus: _uncounted, ...fromOlderApi } = buildScreenedProvider();
  return fromOlderApi as ScreenedProvider;
}
