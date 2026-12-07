import type { ReactNode } from "react";
import { describe, expect, it, vi } from "bun:test";
import { createStore, Provider as JotaiStoreProvider } from "jotai";

import type { DeploymentFlowPhase, PendingClose } from "../useDeploymentFlow/useDeploymentFlow";
import type { DEPENDENCIES } from "./ConfigureDeploymentPanes";
import { ConfigureDeploymentPanes } from "./ConfigureDeploymentPanes";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe("ConfigureDeploymentPanes", () => {
  it("renders all three panes at once without a tabbed navigation", () => {
    setup();

    expect(screen.getByTestId("deployment-pane-mock")).toBeInTheDocument();
    expect(screen.getByTestId("configuration-pane-mock")).toBeInTheDocument();
    expect(screen.getByTestId("marketplace-pane-mock")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pane navigation" })).not.toBeInTheDocument();
  });

  it("does not render the SDL preview pane when the flag is disabled", () => {
    const { SdlPreviewPane } = setup({ isSdlPreviewEnabled: false });

    expect(SdlPreviewPane).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sdl-preview-pane-mock")).not.toBeInTheDocument();
  });

  it("renders the preview pane closed with the preview sdl when the flag is enabled", () => {
    const { SdlPreviewPane } = setup({ isSdlPreviewEnabled: true, previewSdl: 'version: "2.0"' });

    expect(SdlPreviewPane).toHaveBeenCalledWith(expect.objectContaining({ isOpen: false, sdl: 'version: "2.0"' }), expect.anything());
  });

  it("opens the preview pane when it requests opening and closes it back", async () => {
    const { SdlPreviewPane } = setup({ isSdlPreviewEnabled: true });

    await userEvent.click(screen.getByRole("button", { name: "Open SDL preview mock" }));
    expect(SdlPreviewPane).toHaveBeenLastCalledWith(expect.objectContaining({ isOpen: true }), expect.anything());

    await userEvent.click(screen.getByRole("button", { name: "Close SDL preview mock" }));
    expect(SdlPreviewPane).toHaveBeenLastCalledWith(expect.objectContaining({ isOpen: false }), expect.anything());
  });

  it("restores the open state from a previous session", async () => {
    const first = setup({ isSdlPreviewEnabled: true });
    await userEvent.click(screen.getByRole("button", { name: "Open SDL preview mock" }));
    first.unmount();

    const second = setup({ isSdlPreviewEnabled: true, preserveStorage: true });

    await vi.waitFor(() => {
      expect(second.SdlPreviewPane).toHaveBeenLastCalledWith(expect.objectContaining({ isOpen: true }), expect.anything());
    });
  });

  it("threads the selected service and selection handler into the deployment and configuration panes", () => {
    const onSelectService = vi.fn();
    const { DeploymentPane, ConfigurationPane } = setup({ selectedServiceId: "svc-1", onSelectService });

    expect(DeploymentPane).toHaveBeenCalledWith(expect.objectContaining({ selectedServiceId: "svc-1", onSelectService }), expect.anything());
    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ selectedServiceId: "svc-1" }), expect.anything());
  });

  it("threads the sdl, selected placement, its regions, and the lifecycle phase into the marketplace pane", () => {
    const { MarketplacePane } = setup({
      sdl: 'version: "2.0"',
      selectedPlacementName: "dcloud",
      selectedPlacementRegions: ["na-us-west", "eu-west"],
      phase: "quoting",
      dseq: "100"
    });

    expect(MarketplacePane).toHaveBeenCalledWith(
      expect.objectContaining({ sdl: 'version: "2.0"', placementName: "dcloud", regions: ["na-us-west", "eu-west"], phase: "quoting", dseq: "100" }),
      expect.anything()
    );
  });

  it("locks both spec panes and shows a single cancel-and-edit banner while not configuring", () => {
    const { DeploymentPane, ConfigurationPane, PaneLockBanner } = setup({ phase: "quoting" });

    expect(DeploymentPane).toHaveBeenCalledWith(expect.objectContaining({ locked: true }), expect.anything());
    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ locked: "onchain" }), expect.anything());
    expect(PaneLockBanner).toHaveBeenCalledTimes(1);
    expect(PaneLockBanner).toHaveBeenCalledWith(expect.objectContaining({ onCancelAndEdit: expect.any(Function) }), expect.anything());
  });

  it("leaves both spec panes unlocked while a cancelled deployment closes in the background", () => {
    const pendingClose = { dseq: "777", failed: false };
    const { DeploymentPane, ConfigurationPane, PaneLockBanner, BackgroundCloseBanner } = setup({ phase: "configuring", pendingClose });

    expect(DeploymentPane).toHaveBeenCalledWith(expect.objectContaining({ locked: false }), expect.anything());
    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ locked: undefined }), expect.anything());
    expect(PaneLockBanner).not.toHaveBeenCalled();
    expect(BackgroundCloseBanner).toHaveBeenCalledWith(expect.objectContaining({ pendingClose }), expect.anything());
  });

  it("offers a retry on a non-blocking banner when the background close failed", () => {
    const onRetryClose = vi.fn();
    const pendingClose = { dseq: "777", failed: true, message: "close boom" };
    const { BackgroundCloseBanner, DeploymentPane } = setup({ phase: "configuring", pendingClose, onRetryClose });

    expect(BackgroundCloseBanner).toHaveBeenCalledWith(expect.objectContaining({ pendingClose, onRetry: onRetryClose }), expect.anything());
    expect(DeploymentPane).toHaveBeenCalledWith(expect.objectContaining({ locked: false }), expect.anything());
  });

  it("hides the background close banner once nothing is left unaccounted for", () => {
    const { BackgroundCloseBanner } = setup({ phase: "configuring", pendingClose: null });

    expect(BackgroundCloseBanner).not.toHaveBeenCalled();
  });

  it("keeps the lock banner alone while locked, even with a failed close outstanding", () => {
    const { PaneLockBanner, BackgroundCloseBanner } = setup({ phase: "quoting", pendingClose: { dseq: "777", failed: true } });

    expect(PaneLockBanner).toHaveBeenCalledTimes(1);
    expect(BackgroundCloseBanner).not.toHaveBeenCalled();
  });

  it("leaves both spec panes unlocked and hides the lock banner while configuring", () => {
    const { DeploymentPane, ConfigurationPane, PaneLockBanner } = setup({ phase: "configuring" });

    expect(DeploymentPane).toHaveBeenCalledWith(expect.objectContaining({ locked: false }), expect.anything());
    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ locked: undefined }), expect.anything());
    expect(PaneLockBanner).not.toHaveBeenCalled();
  });

  it("locks every configuration card while the deployment is being created", () => {
    const { ConfigurationPane } = setup({ phase: "creating" });

    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ locked: "all" }), expect.anything());
  });

  it("forwards the configuration actions slot into the configuration pane header", () => {
    const actions = <div data-testid="config-actions" />;
    const { ConfigurationPane } = setup({ configurationActions: actions });

    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ actions }), expect.anything());
  });

  it("forwards the configuration header slot into the configuration pane", () => {
    const header = <section aria-label="Template variables" />;
    const { ConfigurationPane } = setup({ configurationHeader: header });

    expect(ConfigurationPane).toHaveBeenCalledWith(expect.objectContaining({ header }), expect.anything());
  });

  function setup(
    input: {
      isSdlPreviewEnabled?: boolean;
      sdl?: string;
      previewSdl?: string;
      preserveStorage?: boolean;
      selectedServiceId?: string;
      selectedPlacementName?: string;
      selectedPlacementRegions?: string[];
      selectedPlacementId?: string;
      onSelectService?: (serviceId: string) => void;
      phase?: DeploymentFlowPhase;
      dseq?: string | null;
      selections?: Record<string, string>;
      onSelectProvider?: (placementId: string, bidId: string) => void;
      onCancelAndEdit?: () => void;
      pendingClose?: PendingClose | null;
      onRetryClose?: () => void;
      configurationActions?: ReactNode;
      configurationHeader?: ReactNode;
    } = {}
  ) {
    const SdlPreviewPane = vi.fn(({ isOpen, onOpen, onClose }: { isOpen: boolean; onOpen: () => void; onClose: () => void }) => (
      <div data-testid="sdl-preview-pane-mock" data-open={isOpen}>
        <button type="button" aria-label="Open SDL preview mock" onClick={onOpen} />
        <button type="button" aria-label="Close SDL preview mock" onClick={onClose} />
      </div>
    ));
    const DeploymentPane = vi.fn(() => <div data-testid="deployment-pane-mock" />);
    const ConfigurationPane = vi.fn(() => <div data-testid="configuration-pane-mock" />);
    const MarketplacePane = vi.fn(() => <div data-testid="marketplace-pane-mock" />);
    const PaneLockBanner = vi.fn(() => <div data-testid="pane-lock-banner-mock" />);
    const BackgroundCloseBanner = vi.fn(() => <div data-testid="background-close-banner-mock" />);
    const dependencies: typeof DEPENDENCIES = {
      DeploymentPane: DeploymentPane as never,
      ConfigurationPane: ConfigurationPane as never,
      MarketplacePane: MarketplacePane as never,
      PaneLockBanner: PaneLockBanner as never,
      BackgroundCloseBanner: BackgroundCloseBanner as never,
      SdlPreviewPane: SdlPreviewPane as never,
      useFlag: (() => input.isSdlPreviewEnabled ?? false) as never
    };

    if (!input.preserveStorage) {
      localStorage.clear();
    }

    const { unmount } = render(
      <JotaiStoreProvider store={createStore()}>
        <ConfigureDeploymentPanes
          sdl={input.sdl ?? ""}
          previewSdl={input.previewSdl ?? ""}
          selectedServiceId={input.selectedServiceId ?? ""}
          selectedPlacementName={input.selectedPlacementName ?? "dcloud"}
          selectedPlacementRegions={input.selectedPlacementRegions}
          selectedPlacementId={input.selectedPlacementId ?? ""}
          onSelectService={input.onSelectService ?? vi.fn()}
          phase={input.phase ?? "configuring"}
          dseq={input.dseq ?? null}
          selections={input.selections ?? {}}
          onSelectProvider={input.onSelectProvider ?? vi.fn()}
          onCancelAndEdit={input.onCancelAndEdit ?? vi.fn()}
          pendingClose={input.pendingClose ?? null}
          onRetryClose={input.onRetryClose ?? vi.fn()}
          deploymentName=""
          onDeploymentNameChange={vi.fn()}
          configurationActions={input.configurationActions}
          configurationHeader={input.configurationHeader}
          dependencies={dependencies}
        />
      </JotaiStoreProvider>
    );

    return { SdlPreviewPane, DeploymentPane, ConfigurationPane, MarketplacePane, PaneLockBanner, BackgroundCloseBanner, unmount };
  }
});
