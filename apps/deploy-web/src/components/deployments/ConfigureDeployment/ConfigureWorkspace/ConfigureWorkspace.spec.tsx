import type { ComponentProps, PropsWithChildren, ReactElement, ReactNode } from "react";
import type { FieldErrors } from "react-hook-form";
import { FormProvider, useForm, useFormContext } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { FittingProvider, ReservedProviderPick } from "@src/components/reservations/ReservationDeployContext";
import type { ReservationProvidersPane } from "@src/components/reservations/ReservationProvidersPane";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { PlacementType, SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { defaultPlacement, defaultService, SSH_VM_IMAGES } from "@src/utils/sdl/data";
import { HELLO_WORLD_IMAGE } from "@src/utils/templates";
import type { AvailabilityPane } from "../AvailabilityPane/AvailabilityPane";
import type { ConfigureEditor } from "../ConfigureEditor/ConfigureEditor";
import { useImageFieldCue } from "../ImageFieldCueProvider/ImageFieldCueProvider";
import type { MarketplacePane } from "../MarketplacePane/MarketplacePane";
import { useUnhostableConfiguration } from "../UnhostableConfigurationProvider/UnhostableConfigurationProvider";
import type { DeploymentCost } from "../useDeploymentCost/useDeploymentCost";
import type { DeploymentIntent } from "../useDeploymentFlow/deploymentIntent";
import type { DeploymentFlow, DeploymentFlowActions } from "../useDeploymentFlow/useDeploymentFlow";
import type { ConfigureWorkspaceHeader } from "./ConfigureWorkspaceHeader/ConfigureWorkspaceHeader";
import type { DeploymentCostBar } from "./DeploymentCostBar/DeploymentCostBar";
import type { LeaveConfigureButton } from "./LeaveConfigureButton/LeaveConfigureButton";
import type { LockedDeploymentRail } from "./LockedDeploymentRail/LockedDeploymentRail";
import type { NoBidsNotice } from "./NoBidsNotice/NoBidsNotice";
import type { PlacementProviderChips } from "./PlacementProviderChips/PlacementProviderChips";
import type { ProvidersSheetBar } from "./ProvidersSheetBar/ProvidersSheetBar";
import type { SshKeyStepDialog } from "./SshKeyStepDialog/SshKeyStepDialog";
import { SSH_KEY_REQUIRED_REASON } from "./SshKeyStepDialog/SshKeyStepDialog";
import { ConfigureWorkspace, DEPENDENCIES } from "./ConfigureWorkspace";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe(ConfigureWorkspace.name, () => {
  it.each<[string, Parameters<typeof setup>[0], ComponentProps<typeof ConfigureWorkspaceHeader>["ctaState"]]>([
    ["asks for nothing while configuring", {}, "request-quotes"],
    ["waits for bids while quoting", { phase: "quoting" }, "requesting"],
    [
      "asks for providers once every placement has bids",
      { phase: "quoting", allPlacementsHaveBids: true, cost: { minPerBlock: 1, maxPerBlock: 1, denom: "uact" } },
      "select-providers"
    ],
    [
      "offers the deploy once every placement has a provider",
      { phase: "quoting", allPlacementsHaveBids: true, selections: { p1: "bid-1", p2: "bid-2" }, cost: { minPerBlock: 1, maxPerBlock: 1, denom: "uact" } },
      "deploy"
    ],
    ["offers close and edit once the bids expired", { phase: "quoting", expired: true }, "close-and-edit"],
    ["offers close and edit once the wait for a first bid ran out", { phase: "quoting", noBidsReceived: true }, "close-and-edit"]
  ])("%s", (_, input, ctaState) => {
    const { headerProps } = setup(input);

    expect(headerProps().ctaState).toBe(ctaState);
  });

  it("hands the header the deploy, the retry and close and edit", () => {
    const { headerProps, onDeploy, retryDeploy, flow } = setup({});

    expect(headerProps()).toMatchObject({ onDeploy, onRetry: retryDeploy, onCloseAndEdit: flow.actions.cancelAndEdit });
  });

  it("puts the back button beside the page title", () => {
    const { headerProps, dependencies } = setup({});

    expect((headerProps().backButton as ReactElement).type).toBe(dependencies.LeaveConfigureButton);
  });

  describe("while configuring", () => {
    it("edits the deployment around the active placement", () => {
      const { editorProps } = setup({});

      expect(editorProps()).toMatchObject({ selectedServiceId: "web", activePlacementId: "p2", deploymentName: "shown-name" });
    });

    it("shows the editor header above the deployment", () => {
      const header = <section aria-label="Template variables" />;
      const { editorProps } = setup({ editorHeader: header });

      expect(editorProps().header).toBe(header);
    });

    it("holds the provider choice back with the reason while something blocks it", () => {
      const { availabilityProps, sheetBarProps, sheetPaneProps } = setup({ blockedReason: "1 required field is empty" });

      expect(availabilityProps().blockedReason).toBe("1 required field is empty");
      expect(sheetBarProps().blockedReason).toBe("1 required field is empty");
      expect(sheetPaneProps().blockedReason).toBe("1 required field is empty");
    });

    it.each(["panel", "bottom bar"])("reports a blocked provider choice from the %s instead of requesting bids", source => {
      const onBlockedAttempt = vi.fn();
      const { availabilityProps, sheetBarProps, requestQuotes, analyticsService, sshKeyStepProps } = setup({
        blockedReason: "1 required field is empty",
        onBlockedAttempt,
        vmSshPubKey: ""
      });
      act(() => sshKeyStepProps().onDismiss());

      act(() => (source === "panel" ? availabilityProps() : sheetBarProps()).onChooseProvider());

      expect(onBlockedAttempt).toHaveBeenCalledTimes(1);
      expect(requestQuotes).not.toHaveBeenCalled();
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_choose_provider_clicked", expect.anything());
      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
    });

    it("leaves the provider choice unblocked without a reason", () => {
      const { availabilityProps, sheetBarProps } = setup({});

      expect(availabilityProps().blockedReason).toBeUndefined();
      expect(sheetBarProps().blockedReason).toBeUndefined();
    });

    it("follows the previous deployment closing in the background in a toast", () => {
      const pendingClose = { dseq: "41", failed: false };
      const { dependencies, flow } = setup({ pendingClose });

      expect(dependencies.BackgroundCloseToast).toHaveBeenCalledWith({ pendingClose, onRetry: flow.actions.retryClose }, expect.anything());
    });

    it("shows no close toast while nothing closes in the background", () => {
      const { dependencies } = setup({});

      expect(dependencies.BackgroundCloseToast).not.toHaveBeenCalled();
    });

    it("shows the network availability of the active placement", () => {
      const { availabilityProps, dependencies } = setup({});

      expect(availabilityProps()).toMatchObject({ sdl: "live-sdl", placementCount: 2, isReady: true, isSubmitting: false });
      expect(availabilityProps().placement).toMatchObject({ id: "p2", name: "gpu-pool" });
      expect(dependencies.MarketplacePane).not.toHaveBeenCalled();
      expect(dependencies.LockedDeploymentRail).not.toHaveBeenCalled();
    });

    it("shows the reservation's providers instead of the network availability when deploying on a reservation", () => {
      const reservedProviderPick = mock<ReservedProviderPick>();
      const { dependencies, reservationPaneProps } = setup({ reservedProviderPick, incompletePlacementId: "p1", blockedReason: "Held" });

      expect(dependencies.AvailabilityPane).not.toHaveBeenCalled();
      expect(reservationPaneProps()).toMatchObject({ pick: reservedProviderPick, isReady: false, isDeployDisabled: false, blockedReason: "Held" });
    });

    it("disables the reservation deploy while screening finds no provider for a placement", () => {
      const { reservationPaneProps } = setup({ reservedProviderPick: mock<ReservedProviderPick>(), hasPlacementWithoutProviders: true });

      expect(reservationPaneProps().isDeployDisabled).toBe(true);
    });

    it("disables the mobile deploy like the pane's while no reserved provider is picked", () => {
      const { sheetBarProps } = setup({ reservedProviderPick: mock<ReservedProviderPick>({ picked: undefined }) });

      expect(sheetBarProps().isChooseProviderDisabled).toBe(true);
    });

    it("keeps the mobile deploy enabled once a reserved provider is picked", () => {
      const { sheetBarProps } = setup({ reservedProviderPick: mock<ReservedProviderPick>({ picked: mock<FittingProvider>() }) });

      expect(sheetBarProps().isChooseProviderDisabled).toBe(false);
    });

    it("offers the way to add the SSH key on the reservation pane once its deploy is held for one", () => {
      const { reservationPaneProps, sshKeyStepProps } = setup({ vmSshPubKey: "", reservedProviderPick: mock<ReservedProviderPick>() });
      act(() => sshKeyStepProps().onDismiss());
      act(() => reservationPaneProps().onDeploy());
      act(() => sshKeyStepProps().onDismiss());

      expect(reservationPaneProps().blockedReason).toBe(SSH_KEY_REQUIRED_REASON);
      expect(reservationPaneProps().blockedAction?.label).toBe("Add SSH key");
    });

    it("renders the notice that warns when the reservation in the link can't be used", () => {
      const { dependencies } = setup({});

      expect(dependencies.ReservationUnavailableNotice).toHaveBeenCalled();
    });

    it("requests bids through the normal flow when deploying on a reservation", () => {
      const { reservationPaneProps, requestQuotes } = setup({ reservedProviderPick: mock<ReservedProviderPick>() });

      act(() => reservationPaneProps().onDeploy());

      expect(requestQuotes).toHaveBeenCalled();
    });

    it("tells the availability panel once screening finds no provider for one of the placements", () => {
      const { availabilityProps, useHasPlacementWithoutProviders } = setup({ hasPlacementWithoutProviders: true });

      expect(availabilityProps().hasPlacementWithoutProviders).toBe(true);
      expect(useHasPlacementWithoutProviders).toHaveBeenCalledWith("live-sdl", [
        expect.objectContaining({ id: "p1", name: "placement-1" }),
        expect.objectContaining({ id: "p2", name: "gpu-pool", regions: ["us-west", "eu-west"] })
      ]);
    });

    it.each([true, false])("tells the editor whether a placement is without providers: %s", hasPlacementWithoutProviders => {
      setup({ hasPlacementWithoutProviders });

      expect(screen.getByLabelText("unhostable")).toHaveTextContent(String(hasPlacementWithoutProviders));
    });

    it("opens the quote request when the hardware is requested from the editor", async () => {
      const { analyticsService, dependencies } = setup({ hasPlacementWithoutProviders: true });

      await userEvent.click(screen.getByRole("button", { name: "Request hardware from the editor" }));

      expect(analyticsService.track).toHaveBeenCalledWith("configure_request_compute_clicked", { category: "deployments", source: "trial_gpu_prompt" });
      expect(dependencies.GpuQuoteRequestFlow).toHaveBeenLastCalledWith(expect.objectContaining({ source: "no_fit" }), expect.anything());
    });

    it("lets the availability panel offer the provider choice while every placement has a provider", () => {
      const { availabilityProps } = setup({ hasPlacementWithoutProviders: false });

      expect(availabilityProps().hasPlacementWithoutProviders).toBe(false);
    });

    it("tells the availability panel while a placement still needs configuring", () => {
      const { availabilityProps } = setup({ incompletePlacementId: "p1" });

      expect(availabilityProps().isReady).toBe(false);
    });

    it("tracks the choice of a provider and requests bids under the typed name", () => {
      const { availabilityProps, requestQuotes, useRequestQuotes, analyticsService } = setup({});

      act(() => availabilityProps().onChooseProvider());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_clicked", { category: "deployments", usesExampleImage: false });
      expect(requestQuotes).toHaveBeenCalled();
      expect(useRequestQuotes).toHaveBeenCalledWith(expect.objectContaining({ deploymentName: "typed-name" }));
    });

    it("tells analytics when the provider choice still runs the onboarding example image", () => {
      const { availabilityProps, analyticsService } = setup({ webImage: HELLO_WORLD_IMAGE });

      act(() => availabilityProps().onChooseProvider());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_clicked", { category: "deployments", usesExampleImage: true });
    });

    it.each([
      ["onRequestCompute", "footer", "configure_reserve"],
      ["onRequestComputeForNoFit", "no_fit_notice", "no_fit"],
      ["onRequestComputeForUnlikelyBids", "not_bidding_notice", "no_bids"]
    ] as const)("opens the quote request from %s with its source", (action, trackedSource, source) => {
      const { availabilityProps, analyticsService, dependencies } = setup({ selectedServiceId: "api", apiGpuModels: ["h100"] });

      act(() => availabilityProps()[action]());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_request_compute_clicked", { category: "deployments", source: trackedSource });
      expect(dependencies.GpuQuoteRequestFlow).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source,
          configuration: {
            summary: expect.objectContaining({ summary: expect.stringContaining("us-west, eu-west") }),
            hardware: { gpuCount: 1, gpuModels: ["h100"], storageBytes: 1024 ** 3, regions: ["us-west", "eu-west"] }
          }
        }),
        expect.anything()
      );
    });

    it("opens the quote request from the no-bid notice", () => {
      const { marketplaceProps, dependencies } = setup({ phase: "quoting", noBidsReceived: true });
      const notice = (marketplaceProps().notice as ReactElement).props as ComponentProps<typeof NoBidsNotice>;

      act(() => notice.onRequestCompute());

      expect(notice.requestLabel).toBe("Request this hardware");
      expect(dependencies.GpuQuoteRequestFlow).toHaveBeenLastCalledWith(expect.objectContaining({ source: "no_bids" }), expect.anything());
    });

    it("closes the quote request when it asks to", () => {
      const { availabilityProps, dependencies } = setup({});
      act(() => availabilityProps().onRequestCompute());
      expect(screen.getByText("GPU quote request")).toBeInTheDocument();

      act(() => dependencies.GpuQuoteRequestFlow.mock.lastCall![0].onClose());

      expect(screen.queryByText("GPU quote request")).not.toBeInTheDocument();
    });

    it("reveals the first invalid service when the request is rejected", () => {
      const { useRequestQuotes, onSelectService } = setup({});
      const { onInvalid } = useRequestQuotes.mock.calls.at(-1)![0];

      act(() => onInvalid?.({ services: { 1: { image: { type: "manual", message: "Image is required" } } } } as FieldErrors<SdlBuilderFormValuesType>));

      expect(onSelectService).toHaveBeenCalledWith("api");
    });

    it("points at the image of the service a rejected request found without one", () => {
      const { useRequestQuotes } = setup({ webImage: "nginx" });
      const { onInvalid } = useRequestQuotes.mock.calls.at(-1)![0];

      act(() => onInvalid?.({ services: { 1: { image: { type: "manual", message: "Image is required" } } } } as FieldErrors<SdlBuilderFormValuesType>));

      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("api:refused_submit");
    });

    it("reveals a service a rejected request found invalid for something other than its image without pointing at the image", () => {
      const { useRequestQuotes, onSelectService } = setup({ webImage: "nginx" });
      const { onInvalid } = useRequestQuotes.mock.calls.at(-1)![0];

      act(() => onInvalid?.({ services: { 1: { title: { type: "manual", message: "Name is required" } } } } as FieldErrors<SdlBuilderFormValuesType>));

      expect(onSelectService).toHaveBeenCalledWith("api");
      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("none");
    });

    it.each<[string, FieldErrors<SdlBuilderFormValuesType>]>([
      ["names only a placement", { placements: { 1: { name: { type: "manual", message: "Name is required" } } } } as FieldErrors<SdlBuilderFormValuesType>],
      [
        "names a placement beside other services",
        { services: {}, placements: { 1: { name: { type: "manual", message: "Name is required" } } } } as FieldErrors<SdlBuilderFormValuesType>
      ]
    ])("reveals the placement's service without pointing at its image when a rejected request %s", (_, errors) => {
      const { useRequestQuotes, onSelectService } = setup({ webImage: "nginx" });
      const { onInvalid } = useRequestQuotes.mock.calls.at(-1)![0];

      act(() => onInvalid?.(errors));

      expect(onSelectService).toHaveBeenCalledWith("api");
      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("none");
    });

    it("selects nothing when a rejected request names no service or placement", () => {
      const { useRequestQuotes, onSelectService } = setup({});
      const { onInvalid } = useRequestQuotes.mock.calls.at(-1)![0];

      act(() => onInvalid?.({}));

      expect(onSelectService).not.toHaveBeenCalled();
    });

    it("points at the image field when the deployment opens without an image", () => {
      setup({ webImage: "", selectedServiceId: "web" });

      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("web:arrival");
    });

    it("points at no image field when the service the deployment opens on already has an image", () => {
      setup({ webImage: "nginx", selectedServiceId: "web" });

      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("none");
    });

    it("drops the cue once the image field followed it", async () => {
      setup({ webImage: "", selectedServiceId: "web" });

      await userEvent.click(screen.getByRole("button", { name: "Follow image field cue" }));

      expect(screen.getByRole("status", { name: "image field cue" })).toHaveTextContent("none");
    });

    it("offers the import and the reset in the editor toolbar", () => {
      const { dependencies, editorProps, onImport, onReset } = setup({});
      render(editorProps().toolbar as ReactElement);

      expect(dependencies.SdlImportExport).toHaveBeenCalledWith(
        expect.objectContaining({ variant: "toolbar", sdl: "live-sdl", deploymentName: "shown-name", canImport: true, onImport }),
        expect.anything()
      );
      expect(dependencies.ResetConfigurationButton).toHaveBeenCalledWith(expect.objectContaining({ disabled: false, onReset }), expect.anything());
    });

    it("offers saving the live configuration as a template in the editor toolbar", () => {
      const { dependencies, editorProps } = setup({});
      render(editorProps().toolbar as ReactElement);

      expect(dependencies.SaveAsTemplateButton).toHaveBeenCalledWith(
        expect.objectContaining({ sdl: "live-sdl", deploymentName: "shown-name", disabled: false }),
        expect.anything()
      );
    });

    it("screens every placement so the picker has each placement's providers once screening pauses", () => {
      const { useScreenedProviders } = setup({});

      expect(useScreenedProviders).toHaveBeenCalledWith({ sdl: "live-sdl", placementName: "placement-1", regions: [], enabled: true });
      expect(useScreenedProviders).toHaveBeenCalledWith({ sdl: "live-sdl", placementName: "gpu-pool", regions: ["us-west", "eu-west"], enabled: true });
    });

    it("keeps the availability of the active placement in a sheet behind the bottom bar", () => {
      const { sheetBarProps, sheetPaneProps, dependencies } = setup({});

      expect((sheetBarProps().sheet as ReactElement).type).toBe(dependencies.AvailabilityPane);
      expect(sheetPaneProps()).toMatchObject({ sdl: "live-sdl", placementCount: 2, isReady: true, isSubmitting: false, hasPlacementWithoutProviders: false });
      expect(sheetPaneProps().placement).toMatchObject({ id: "p2", name: "gpu-pool" });
      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(dependencies.DeploymentCostBar).not.toHaveBeenCalled();
    });

    it.each([true, false])("holds the provider choice in the bottom bar while a placement without providers is %s", hasPlacementWithoutProviders => {
      const { sheetBarProps } = setup({ hasPlacementWithoutProviders });

      expect(sheetBarProps().isChooseProviderDisabled).toBe(hasPlacementWithoutProviders);
    });

    it("tracks the choice of a provider from the bottom bar and requests bids", () => {
      const { sheetBarProps, requestQuotes, analyticsService } = setup({});

      act(() => sheetBarProps().onChooseProvider());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_clicked", { category: "deployments", usesExampleImage: false });
      expect(requestQuotes).toHaveBeenCalled();
    });

    it("opens the providers sheet and closes it before requesting bids from it", () => {
      const { sheetBarProps, sheetPaneProps, requestQuotes } = setup({});

      act(() => sheetBarProps().onSheetOpenChange(true));
      expect(sheetBarProps().isSheetOpen).toBe(true);

      act(() => sheetPaneProps().onChooseProvider());

      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(requestQuotes).toHaveBeenCalled();
    });

    it("closes the providers sheet before asking for compute from it", () => {
      const { sheetBarProps, sheetPaneProps, analyticsService } = setup({});
      act(() => sheetBarProps().onSheetOpenChange(true));

      act(() => sheetPaneProps().onRequestCompute());

      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(analyticsService.track).toHaveBeenCalledWith("configure_request_compute_clicked", { category: "deployments", source: "footer" });
      expect(screen.getByText("GPU quote request")).toBeInTheDocument();
    });

    it("closes the providers sheet when it asks to", () => {
      const { sheetBarProps } = setup({});
      act(() => sheetBarProps().onSheetOpenChange(true));

      act(() => sheetBarProps().onSheetOpenChange(false));

      expect(sheetBarProps().isSheetOpen).toBe(false);
    });
  });

  describe("when a VM service has no SSH key", () => {
    it("asks for the key up front on a new VM setup", () => {
      const { sshKeyStepProps } = setup({ vmSshPubKey: "" });

      expect(screen.getByText("SSH key step")).toBeInTheDocument();
      expect(sshKeyStepProps()).toMatchObject({ source: "setup", serviceIndex: 1 });
    });

    it("goes back to configuring once the key is added up front, without requesting bids", () => {
      const { sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });

      act(() => sshKeyStepProps().onContinue());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("lets the user skip the key up front", () => {
      const { sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });

      act(() => sshKeyStepProps().onDismiss());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("leaves a resumed deployment alone", () => {
      setup({ phase: "quoting", vmSshPubKey: "" });

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
    });

    it("opens the key step instead of requesting bids when Choose provider is pressed", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes, analyticsService } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());

      act(() => availabilityProps().onChooseProvider());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_clicked", { category: "deployments", usesExampleImage: false });
      expect(screen.getByText("SSH key step")).toBeInTheDocument();
      expect(sshKeyStepProps()).toMatchObject({ source: "choose_provider", serviceIndex: 1 });
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("goes straight on to bids once the key is added from Choose provider", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());

      act(() => sshKeyStepProps().onContinue());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).toHaveBeenCalledTimes(1);
    });

    it("stays on the configuration when the key step from Choose provider is dismissed", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());

      act(() => sshKeyStepProps().onDismiss());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("opens the key step from the bottom bar and closes the providers sheet", () => {
      const { sheetBarProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => sheetBarProps().onSheetOpenChange(true));

      act(() => sheetBarProps().onChooseProvider());

      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(sshKeyStepProps().source).toBe("choose_provider");
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("leaves Choose provider unblocked when only the step up front was skipped", () => {
      const { availabilityProps, sheetBarProps, sshKeyStepProps } = setup({ vmSshPubKey: "" });

      act(() => sshKeyStepProps().onDismiss());

      expect(availabilityProps().blockedReason).toBeUndefined();
      expect(availabilityProps().blockedAction).toBeUndefined();
      expect(sheetBarProps().blockedReason).toBeUndefined();
    });

    it("shows why Choose provider is held, with a way to add the key, once the step from Choose provider is declined", () => {
      const { availabilityProps, sheetBarProps, sheetPaneProps, sshKeyStepProps } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());

      act(() => sshKeyStepProps().onDismiss());

      expect(availabilityProps().blockedReason).toBe(SSH_KEY_REQUIRED_REASON);
      expect(availabilityProps().blockedAction?.label).toBe("Add SSH key");
      expect(sheetBarProps().blockedReason).toBe(SSH_KEY_REQUIRED_REASON);
      expect(sheetBarProps().blockedAction?.label).toBe("Add SSH key");
      expect(sheetPaneProps().blockedReason).toBe(SSH_KEY_REQUIRED_REASON);
    });

    it("reports a later Choose provider press as blocked instead of reopening the declined step", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes, analyticsService } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());

      act(() => availabilityProps().onChooseProvider());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", { category: "deployments", reasons: ["ssh_key_missing"] });
    });

    it("opens the key step from the blocked notice and goes straight on to bids once the key is added", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());

      act(() => availabilityProps().blockedAction?.onClick());

      expect(sshKeyStepProps()).toMatchObject({ source: "blocked_notice", serviceIndex: 1 });

      act(() => sshKeyStepProps().onContinue());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).toHaveBeenCalledTimes(1);
    });

    it("does not request bids after the key step from the blocked notice when no provider can host the configuration", () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "", hasPlacementWithoutProviders: true });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().blockedAction?.onClick());

      act(() => sshKeyStepProps().onContinue());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).not.toHaveBeenCalled();
    });

    it("closes the providers sheet when the key step is opened from the bottom bar's notice", () => {
      const { availabilityProps, sheetBarProps, sshKeyStepProps } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());
      act(() => sheetBarProps().onSheetOpenChange(true));

      act(() => sheetBarProps().blockedAction?.onClick());

      expect(sheetBarProps().isSheetOpen).toBe(false);
      expect(sshKeyStepProps().source).toBe("blocked_notice");
    });

    it("keeps Choose provider held when the key step from the blocked notice is declined again", () => {
      const { availabilityProps, sshKeyStepProps } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().blockedAction?.onClick());

      act(() => sshKeyStepProps().onDismiss());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(availabilityProps().blockedReason).toBe(SSH_KEY_REQUIRED_REASON);
    });

    it("lifts the hold once the VM has a key", async () => {
      const { availabilityProps, sshKeyStepProps, requestQuotes } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().blockedAction?.onClick());
      act(() => screen.getByRole("button", { name: "Paste key" }).click());
      act(() => sshKeyStepProps().onDismiss());

      await waitFor(() => expect(availabilityProps().blockedReason).toBeUndefined());
      expect(availabilityProps().blockedAction).toBeUndefined();

      act(() => availabilityProps().onChooseProvider());

      expect(requestQuotes).toHaveBeenCalledTimes(1);
    });

    it("keeps the reason given by the page over the missing key", () => {
      const { availabilityProps, sshKeyStepProps, rerender } = setup({ vmSshPubKey: "" });
      act(() => sshKeyStepProps().onDismiss());
      act(() => availabilityProps().onChooseProvider());
      act(() => sshKeyStepProps().onDismiss());

      rerender({ phase: "configuring", blockedReason: "1 required field is empty" });

      expect(availabilityProps().blockedReason).toBe("1 required field is empty");
      expect(availabilityProps().blockedAction).toBeUndefined();
    });
  });

  describe("when every VM service has an SSH key", () => {
    it("does not ask for a key up front", () => {
      setup({ vmSshPubKey: "ssh-ed25519 AAAA" });

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
    });

    it("requests bids straight from Choose provider", () => {
      const { availabilityProps, requestQuotes } = setup({ vmSshPubKey: "ssh-ed25519 AAAA" });

      act(() => availabilityProps().onChooseProvider());

      expect(screen.queryByText("SSH key step")).not.toBeInTheDocument();
      expect(requestQuotes).toHaveBeenCalledTimes(1);
    });
  });

  describe("once bids are requested", () => {
    it("locks the deployment into a rail under its name", () => {
      const { railProps, dependencies } = setup({ phase: "quoting" });

      expect(railProps().deploymentName).toBe("shown-name");
      expect(dependencies.ConfigureEditor).not.toHaveBeenCalled();
    });

    it("unlocks the configuration from the rail and tracks it", () => {
      const { railProps, flow, analyticsService } = setup({ phase: "quoting" });

      act(() => railProps().onEdit());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_edit_clicked", { category: "deployments" });
      expect(flow.actions.cancelAndEdit).toHaveBeenCalled();
    });

    it("picks providers in the expanded marketplace of the active placement", () => {
      const { marketplaceProps, onSelectProvider, dependencies } = setup({ phase: "quoting", selections: { p2: "bid-2" } });

      expect(marketplaceProps()).toMatchObject({
        variant: "expanded",
        placementName: "gpu-pool",
        regions: ["us-west", "eu-west"],
        selectedPlacementId: "p2",
        selectedBidId: "bid-2",
        onSelectProvider
      });
      expect(dependencies.AvailabilityPane).not.toHaveBeenCalled();
    });

    it("shows which placement a provider is picked for and moves to another one from its chip", () => {
      const { chipsProps, onSelectService } = setup({ phase: "quoting", selections: { p1: "bid-1" } });

      expect(chipsProps()).toMatchObject({ dseq: "42", selections: { p1: "bid-1" }, activePlacementId: "p2" });
      act(() => chipsProps().onSelectPlacement("p1"));

      expect(onSelectService).toHaveBeenCalledWith("web");
    });

    it("explains in the marketplace that no provider bid once the wait for a first bid ran out", () => {
      const { marketplaceProps, dependencies } = setup({ phase: "quoting", noBidsReceived: true });

      expect((marketplaceProps().notice as ReactElement).type).toBe(dependencies.NoBidsNotice);
      expect(((marketplaceProps().notice as ReactElement).props as ComponentProps<typeof NoBidsNotice>).dseq).toBe("42");
    });

    it("hands the no-bids notice the nvidia gpu pool the deployment asked for", () => {
      const { marketplaceProps } = setup({ phase: "quoting", noBidsReceived: true, apiGpuModels: ["h100"] });

      expect(((marketplaceProps().notice as ReactElement).props as ComponentProps<typeof NoBidsNotice>).gpu).toEqual({
        vendor: "nvidia",
        model: "h100",
        memory: undefined,
        interface: undefined,
        gpuCount: 1
      });
    });

    it("hands the no-bids notice no gpu when the deployment asks for none", () => {
      const { marketplaceProps } = setup({ phase: "quoting", noBidsReceived: true });

      expect(((marketplaceProps().notice as ReactElement).props as ComponentProps<typeof NoBidsNotice>).gpu).toBeNull();
    });

    it("keeps the waiting card while the wait for a first bid is still running", () => {
      const { marketplaceProps } = setup({ phase: "quoting" });

      expect(marketplaceProps().notice).toBeUndefined();
    });

    it("asks for more capacity from the no-bid notice and tracks that the request came from there", () => {
      const { marketplaceProps, analyticsService, dependencies } = setup({ phase: "quoting", noBidsReceived: true, selectedServiceId: "api" });

      act(() => ((marketplaceProps().notice as ReactElement).props as ComponentProps<typeof NoBidsNotice>).onRequestCompute());

      expect(analyticsService.track).toHaveBeenCalledWith("configure_request_compute_clicked", { category: "deployments", source: "no_bids_notice" });
      expect(dependencies.GpuQuoteRequestFlow).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: "no_bids",
          configuration: expect.objectContaining({
            summary: expect.objectContaining({ summary: "0.1 vCPU · 512 MiB memory · 1 GiB storage · us-west, eu-west" })
          })
        }),
        expect.anything()
      );
    });

    it("keeps screening paused while the bids are live", () => {
      const { useScreenedProviders } = setup({ phase: "quoting" });

      expect(useScreenedProviders).toHaveBeenCalledWith(expect.objectContaining({ placementName: "gpu-pool", enabled: false }));
    });

    it("swaps the bottom bar for the deployment cost, the bid window and the bid phase action", () => {
      const cost = { minPerBlock: 1, maxPerBlock: 2, denom: "uact" };
      const { costBarProps, onDeploy, retryDeploy, flow, dependencies } = setup({ phase: "quoting", allPlacementsHaveBids: true, expired: true, cost });

      expect(costBarProps()).toMatchObject({
        ctaState: "select-providers",
        cost,
        expiry: { secondsLeft: 0, isExpired: true },
        onDeploy,
        onRetry: retryDeploy,
        onCloseAndEdit: flow.actions.cancelAndEdit
      });
      expect(dependencies.ProvidersSheetBar).not.toHaveBeenCalled();
    });
  });

  it("holds the deploy and the retry back in the header and the bottom bar while something blocks them", () => {
    const onBlockedAttempt = vi.fn();
    const { headerProps, costBarProps } = setup({
      phase: "quoting",
      allPlacementsHaveBids: true,
      selections: { p1: "bid-1", p2: "bid-2" },
      cost: { minPerBlock: 1, maxPerBlock: 1, denom: "uact" },
      blockedReason: "1 required field is empty",
      onBlockedAttempt
    });

    expect(headerProps()).toMatchObject({ blockedReason: "1 required field is empty", onBlockedAttempt });
    expect(costBarProps()).toMatchObject({ blockedReason: "1 required field is empty", onBlockedAttempt });
  });

  it("hands the back button the intent, so it returns to where the deployment started", () => {
    const { leaveProps, intent } = setup({});

    expect(leaveProps().intent).toBe(intent);
  });

  it("leaves without asking while the deployment is only being configured", () => {
    const { leaveProps } = setup({});

    expect(leaveProps()).toMatchObject({ needsConfirmation: false, canEditInstead: false });
  });

  it("asks before leaving a pending deployment and hands the question what would be lost", () => {
    const { leaveProps, onDiscard } = setup({ phase: "quoting", bidCount: 1 });

    expect(leaveProps()).toMatchObject({
      needsConfirmation: true,
      deploymentName: "shown-name",
      serviceCount: 2,
      placementCount: 2,
      hasBids: true,
      canEditInstead: true,
      onDiscard
    });
  });

  it("asks before leaving while a previous deployment is still closing", () => {
    const { leaveProps } = setup({ pendingClose: { dseq: "41", failed: true } });

    expect(leaveProps()).toMatchObject({ needsConfirmation: true, hasBids: false });
  });

  it("asks before leaving while the create request is still out", () => {
    const { leaveProps } = setup({ phase: "creating" });

    expect(leaveProps()).toMatchObject({ needsConfirmation: true });
  });

  it("leaves without asking once the api finishes the create in the background", () => {
    const { leaveProps } = setup({ phase: "creating", isCreatingInBackground: true });

    expect(leaveProps()).toMatchObject({ needsConfirmation: false });
  });

  it("still asks before leaving a background create while a previous deployment is closing", () => {
    const { leaveProps } = setup({ phase: "creating", isCreatingInBackground: true, pendingClose: { dseq: "41", failed: false } });

    expect(leaveProps()).toMatchObject({ needsConfirmation: true });
  });

  it.each([true, false])("tells the back link whether the lease is in flight (%s), so leaving never discards one that may still land", isLeaseInFlight => {
    const { leaveProps } = setup({ phase: "deploying", isLeaseInFlight });

    expect(leaveProps()).toMatchObject({ isLeaseInFlight });
  });

  it("follows the bid window in a toast", () => {
    const { dependencies } = setup({ phase: "quoting", expired: true });

    expect(dependencies.BidWindowToast).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "quoting", dseq: "42", sdl: "live-sdl", expiry: { secondsLeft: 0, isExpired: true }, noBidsReceived: false }),
      expect.anything()
    );
  });

  it("keeps a failed close in a toast once the create queued behind it gave up", () => {
    const pendingClose = { dseq: "41", failed: true };
    const { dependencies } = setup({ phase: "error", pendingClose });

    expect(dependencies.BackgroundCloseToast).toHaveBeenCalledWith(expect.objectContaining({ pendingClose }), expect.anything());
  });

  it("leaves the toast to the bid window while the requested bids come in behind a close", () => {
    const { dependencies } = setup({ phase: "creating", pendingClose: { dseq: "41", failed: false } });

    expect(dependencies.BackgroundCloseToast).not.toHaveBeenCalled();
  });

  it("tells the bid window toast once the wait for a first bid ran out", () => {
    const { dependencies } = setup({ phase: "quoting", noBidsReceived: true });

    expect(dependencies.BidWindowToast).toHaveBeenLastCalledWith(expect.objectContaining({ noBidsReceived: true }), expect.anything());
  });

  it("slides from the editor to the picker once bids are requested, and back after Edit", async () => {
    const { dependencies, rerender } = setup({});

    rerender({ phase: "quoting" });

    expect(dependencies.LockedDeploymentRail).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText("editor")).not.toBeInTheDocument());

    rerender({ phase: "configuring" });

    await waitFor(() => expect(screen.queryByText("rail")).not.toBeInTheDocument());
    expect(screen.getByText("editor")).toBeInTheDocument();
  });

  it("moves the focus to the picker when it sat on the panel that left, and says so", () => {
    const { rerender } = setup({});
    screen.getByRole("button", { name: "Choose a provider" }).focus();

    rerender({ phase: "quoting" });

    expect(screen.getByRole("heading", { name: "Compute Marketplace" })).toHaveFocus();
    expect(screen.getByText("Pick a provider for each placement.")).toBeInTheDocument();
  });

  it("leaves the focus alone when it sat outside the panels", () => {
    const { rerender } = setup({});
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();

    rerender({ phase: "quoting" });

    expect(outside).toHaveFocus();
    outside.remove();
  });

  it("shows the sdl preview", () => {
    const { dependencies } = setup({});

    expect(dependencies.SdlPreviewPane).toHaveBeenCalledWith(expect.objectContaining({ sdl: "preview-sdl" }), expect.anything());
  });

  it("marks in the marketplace both what the onboarding deploy handed over and what it recommended itself", () => {
    const { marketplaceProps } = setup({
      phase: "quoting",
      recommendedBidIds: ["bid-handed"],
      recommendedPicks: { p2: "bid-second", "another-placement": "bid-other" }
    });

    expect(marketplaceProps().recommendedBidIds).toEqual(["bid-handed", "bid-second", "bid-other"]);
    expect(marketplaceProps().cheapestRecommendedBidId).toBe("bid-second");
    expect((marketplaceProps().chips as ReactElement<{ recommendedBidIds: string[] }>).props.recommendedBidIds).toEqual([
      "bid-handed",
      "bid-second",
      "bid-other"
    ]);
  });

  function setup(input: {
    phase?: DeploymentFlow["phase"];
    selections?: Record<string, string>;
    recommendedBidIds?: string[];
    recommendedPicks?: Record<string, string>;
    allPlacementsHaveBids?: boolean;
    cost?: DeploymentCost | null;
    expired?: boolean;
    incompletePlacementId?: string;
    bidCount?: number;
    pendingClose?: DeploymentFlow["pendingClose"];
    isCreatingInBackground?: boolean;
    isLeaseInFlight?: boolean;
    selectedServiceId?: string;
    noBidsReceived?: boolean;
    apiGpuModels?: string[];
    hasPlacementWithoutProviders?: boolean;
    vmSshPubKey?: string;
    webImage?: string;
    editorHeader?: ReactNode;
    blockedReason?: string;
    onBlockedAttempt?: () => void;
    reservedProviderPick?: ReservedProviderPick;
  }) {
    const first = { ...defaultPlacement({ name: "placement-1" }), id: "p1", regions: [] };
    const second = { ...defaultPlacement({ name: "gpu-pool" }), id: "p2", regions: ["us-west", "eu-west"] };
    const apiOverrides =
      input.vmSshPubKey === undefined ? { title: "api" } : { title: "api", image: SSH_VM_IMAGES["Ubuntu 24.04"], sshPubKey: input.vmSshPubKey };
    const values: SdlBuilderFormValuesType = {
      placements: [first, second],
      services: [
        { ...defaultService("p1", { title: "web", image: input.webImage ?? "" }), id: "web" },
        { ...withGpuModels(defaultService("p2", apiOverrides), input.apiGpuModels), id: "api" }
      ],
      endpoints: []
    };
    const analyticsService = mock<AnalyticsService>();
    const requestQuotes = vi.fn(() => Promise.resolve());
    const retryDeploy = vi.fn();
    const cancelAndEdit = vi.fn();
    const useRequestQuotes = vi.fn<typeof DEPENDENCIES.useRequestQuotes>(() => requestQuotes);
    const useScreenedProviders = vi.fn<typeof DEPENDENCIES.useScreenedProviders>(() => ({
      providers: [],
      isLoading: false,
      isError: false,
      isInvalid: false,
      exclusions: [],
      isRefreshing: false
    }));
    const useHasPlacementWithoutProviders = vi.fn<typeof DEPENDENCIES.useHasPlacementWithoutProviders>(() => input.hasPlacementWithoutProviders ?? false);
    const onSelectService = vi.fn();
    const onSelectProvider = vi.fn();
    const onDeploy = vi.fn();
    const onImport = vi.fn();
    const onReset = vi.fn();
    const onDiscard = vi.fn();
    const dependencies = MockComponents(DEPENDENCIES, {
      ConfigureEditor: vi.fn(ConfigureEditorStub),
      AvailabilityPane: vi.fn(() => <button type="button">Choose a provider</button>),
      LockedDeploymentRail: vi.fn(() => <span>rail</span>),
      MarketplacePane: vi.fn(() => (
        <h2 tabIndex={-1} className="outline-none">
          Compute Marketplace
        </h2>
      )),
      GpuQuoteRequestFlow: vi.fn(() => <div>GPU quote request</div>),
      SshKeyStepDialog: vi.fn(SshKeyStepDialogStub),
      useSdlPreviewPanel: () => ({ isOpen: false, open: vi.fn(), close: vi.fn() }),
      useGpuModels: () => mock<ReturnType<typeof DEPENDENCIES.useGpuModels>>({ data: [] }),
      useQuoteExpiry: () => (input.expired ? { secondsLeft: 0, isExpired: true } : null),
      useDeploymentCost: () => input.cost ?? null,
      useRequestQuotes,
      useRetryDeploy: () => retryDeploy,
      useConfigurationStatus: () => ({
        placementStatus: placementId => (placementId === input.incompletePlacementId ? "incomplete" : "complete")
      }),
      useScreenedProviders,
      useHasPlacementWithoutProviders,
      useReservedProviderPick: () => input.reservedProviderPick ?? null,
      useServices: () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService })
    });
    const flowIn = (phase: DeploymentFlow["phase"]) => {
      const flow = mock<DeploymentFlow>({
        phase,
        dseq: "42",
        pendingClose: input.pendingClose ?? null,
        isCreatingInBackground: input.isCreatingInBackground ?? false,
        isLeaseInFlight: input.isLeaseInFlight ?? false,
        deployError: undefined,
        noBidsReceived: input.noBidsReceived ?? false,
        bids: Array.from({ length: input.bidCount ?? 0 }, () => mock<DeploymentFlow["bids"][number]>()),
        recommendedBidIds: input.recommendedBidIds ?? [],
        recommendedPicks: input.recommendedPicks ?? {},
        actions: mock<DeploymentFlowActions>({ cancelAndEdit })
      });
      flow.selections = input.selections ?? {};
      return flow;
    };
    const flow = flowIn(input.phase ?? "configuring");
    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values });
      return <FormProvider {...form}>{children}</FormProvider>;
    };
    const intent: DeploymentIntent = { templateId: "akash-network-awesome-akash-comfyui", sdlStrategy: "edit", bidStrategy: "select", vm: false };
    const workspace = (currentFlow: DeploymentFlow, blockedReason = input.blockedReason) => (
      <ConfigureWorkspace
        intent={intent}
        flow={currentFlow}
        sdl="live-sdl"
        previewSdl="preview-sdl"
        selectedServiceId={input.selectedServiceId ?? "web"}
        selectedPlacement={second as PlacementType}
        onSelectService={onSelectService}
        onSelectProvider={onSelectProvider}
        deploymentName="shown-name"
        typedDeploymentName="typed-name"
        onDeploymentNameChange={vi.fn()}
        onDeploy={onDeploy}
        allPlacementsHaveBids={input.allPlacementsHaveBids ?? false}
        onImport={onImport}
        onReset={onReset}
        onDiscard={onDiscard}
        editorHeader={input.editorHeader}
        blockedReason={blockedReason}
        onBlockedAttempt={input.onBlockedAttempt}
        dependencies={dependencies}
      />
    );
    const rendered = render(workspace(flow), { wrapper: Wrapper });

    return {
      dependencies,
      intent,
      flow,
      analyticsService,
      requestQuotes,
      retryDeploy,
      useRequestQuotes,
      useScreenedProviders,
      useHasPlacementWithoutProviders,
      onSelectService,
      onSelectProvider,
      onDeploy,
      onImport,
      onReset,
      onDiscard,
      leaveProps: () => {
        const header = dependencies.ConfigureWorkspaceHeader.mock.calls.at(-1)?.[0] as ComponentProps<typeof ConfigureWorkspaceHeader>;
        return (header.backButton as ReactElement).props as ComponentProps<typeof LeaveConfigureButton>;
      },
      rerender: (next: { phase: DeploymentFlow["phase"]; blockedReason?: string }) =>
        rendered.rerender(workspace(flowIn(next.phase), next.blockedReason ?? input.blockedReason)),
      headerProps: () => dependencies.ConfigureWorkspaceHeader.mock.calls.at(-1)?.[0] as ComponentProps<typeof ConfigureWorkspaceHeader>,
      editorProps: () => dependencies.ConfigureEditor.mock.calls.at(-1)?.[0] as ComponentProps<typeof ConfigureEditor>,
      reservationPaneProps: () => dependencies.ReservationProvidersPane.mock.calls.at(-1)?.[0] as ComponentProps<typeof ReservationProvidersPane>,
      availabilityProps: () => dependencies.AvailabilityPane.mock.calls.at(-1)?.[0] as ComponentProps<typeof AvailabilityPane>,
      sheetBarProps: () => dependencies.ProvidersSheetBar.mock.calls.at(-1)?.[0] as ComponentProps<typeof ProvidersSheetBar>,
      sshKeyStepProps: () => dependencies.SshKeyStepDialog.mock.calls.at(-1)?.[0] as ComponentProps<typeof SshKeyStepDialog>,
      sheetPaneProps: () => {
        const sheetBar = dependencies.ProvidersSheetBar.mock.calls.at(-1)?.[0] as ComponentProps<typeof ProvidersSheetBar>;
        return (sheetBar.sheet as ReactElement).props as ComponentProps<typeof AvailabilityPane>;
      },
      costBarProps: () => dependencies.DeploymentCostBar.mock.calls.at(-1)?.[0] as ComponentProps<typeof DeploymentCostBar>,
      railProps: () => dependencies.LockedDeploymentRail.mock.calls.at(-1)?.[0] as ComponentProps<typeof LockedDeploymentRail>,
      marketplaceProps: () => dependencies.MarketplacePane.mock.calls.at(-1)?.[0] as ComponentProps<typeof MarketplacePane>,
      chipsProps: () => {
        const marketplace = dependencies.MarketplacePane.mock.calls.at(-1)?.[0] as ComponentProps<typeof MarketplacePane>;
        return (marketplace.chips as ReactElement).props as ComponentProps<typeof PlacementProviderChips>;
      }
    };
  }

  function withGpuModels(service: ServiceType, models: string[] | undefined): ServiceType {
    if (!models) return service;
    return {
      ...service,
      profile: { ...service.profile, hasGpu: true, gpu: 1, gpuModels: models.map(name => ({ vendor: "nvidia", name, memory: "", interface: "" })) }
    };
  }

  function ConfigureEditorStub() {
    const { cue, onCueFollowed } = useImageFieldCue();
    const { isUnhostable, onRequestHardware } = useUnhostableConfiguration();
    return (
      <div>
        <span>editor</span>
        <output aria-label="image field cue">{cue ? `${cue.serviceId}:${cue.reason}` : "none"}</output>
        <button type="button" onClick={onCueFollowed}>
          Follow image field cue
        </button>
        <output aria-label="unhostable">{String(isUnhostable)}</output>
        <button type="button" onClick={onRequestHardware}>
          Request hardware from the editor
        </button>
      </div>
    );
  }

  function SshKeyStepDialogStub({ serviceIndex }: ComponentProps<typeof SshKeyStepDialog>) {
    const { setValue } = useFormContext<SdlBuilderFormValuesType>();
    return (
      <div>
        <span>SSH key step</span>
        <button type="button" onClick={() => setValue(`services.${serviceIndex}.sshPubKey`, "ssh-ed25519 AAAA")}>
          Paste key
        </button>
      </div>
    );
  }
});
