import type { ReactElement } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import type { TemplateOutput } from "@akashnetwork/http-sdk";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { afterEach, describe, expect, it, onTestFinished, vi } from "bun:test";

import type { App } from "@src/components/apps/appBuild/appBuild";
import { LEASE_CLOSED_EARLY_REASON } from "@src/components/feedback/deploymentOutcome/deploymentOutcome";
import type { DeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import type { Activity } from "@src/queries/useLatestActivitiesQuery";
import type { RecordedDeploymentOutcome } from "@src/store/deploymentOutcomeStore";
import type { DeploymentDto, DetectedLeaseGpus, LeaseDto, LeaseGpusByLease, OfferedLeaseGpus } from "@src/types/deployment";
import type { DeploymentLocation } from "@src/types/project";
import type { ApiProviderList } from "@src/types/provider";
import type { DeploymentGettingStartedProps } from "./DeploymentGettingStarted/DeploymentGettingStarted";
import type { DeploymentPlacementsProps } from "./DeploymentPlacements/DeploymentPlacements";
import type { DeploymentUpdateProps } from "./DeploymentUpdate/DeploymentUpdate";
import { DEPENDENCIES, DeploymentDetail } from "./DeploymentDetail";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildActivity } from "@tests/seeders/activity";
import { buildApp } from "@tests/seeders/app";
import { MockComponents } from "@tests/unit/mocks";

const DETECTED_GPUS: DetectedLeaseGpus = {
  services: [{ service: "web", gpus: [{ vendor: "nvidia", model: "h100", displayName: "H100", memoryMb: 81559, interface: "sxm", count: 1 }] }],
  driverVersion: "550.54.15",
  detectedAt: "2026-09-21T10:00:00.000Z"
};

const OFFERED_GPUS: OfferedLeaseGpus = {
  gpus: [{ vendor: "nvidia", model: "a100", displayName: "A100", ram: "80Gi", interface: "sxm", count: 1 }],
  recordedAt: "2026-09-21T09:00:00.000Z"
};

describe("DeploymentDetail", () => {
  afterEach(function restoreUrlMutatedByTabNavigation() {
    window.history.replaceState(window.history.state, "", "/");
  });

  it("renders the tab bar and lease rows when the deployment and leases are loaded", () => {
    setup();

    expect(screen.getByRole("tab", { name: "Details" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Update" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Settings" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Billing & Notifications" })).not.toBeInTheDocument();
    expect(screen.getByText("placements")).toBeInTheDocument();
  });

  it("offers a caller who only reads this deployment no update or shell tab", () => {
    setup({ canManage: false });

    expect(screen.getByRole("tab", { name: "Logs" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Update" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Shell" })).not.toBeInTheDocument();
  });

  it("looks for the deployment in the user's other organizations only once it is missing here, keeping the query", () => {
    const { useOpenDeploymentInItsOrganization } = setup({ error: new Error("Deployment not found"), tab: "LOGS" });

    expect(useOpenDeploymentInItsOrganization).toHaveBeenLastCalledWith({ dseq: "1786440078202", isMissingHere: true, query: "tab=LOGS" });
  });

  it("renders the reclamation banner between the detail header and the tabs", () => {
    setup();

    const header = screen.getByText("detail-header");
    const banner = screen.getByText("reclamation-banner");
    const tabList = screen.getByRole("tablist");

    expect(isRenderedBefore(header, banner)).toBe(true);
    expect(isRenderedBefore(banner, tabList)).toBe(true);
  });

  it("tracks a navigate_tab analytics event when switching tabs", async () => {
    const { analyticsService } = setup();

    await userEvent.click(screen.getByRole("tab", { name: "Logs" }));

    expect(analyticsService.track).toHaveBeenCalledWith("navigate_tab", expect.objectContaining({ tab: "LOGS", category: "deployments" }));
    expect(window.location.search).toBe("?tab=LOGS");
    expect(screen.getByText("logs")).toBeInTheDocument();
  });

  it("opens the update editor on the Update tab from the ?tab= query param", () => {
    setup({ tab: "UPDATE" });

    expect(screen.getByText("structured-update")).toBeInTheDocument();
  });

  it("returns to Details and clears the update tab from the url once the manifest editor closes", async () => {
    const { DeploymentUpdate } = setup({ tab: "UPDATE" });
    render(<>{DeploymentUpdate.mock.calls[0][0].fallback}</>);

    await userEvent.click(screen.getByRole("button", { name: "close-manifest-editor" }));

    expect(window.location.search).toBe("?tab=DETAILS");
    expect(screen.getByText("placements")).toBeInTheDocument();
  });

  it("opens the deployment settings on the Settings tab from the ?tab= query param", () => {
    setup({ tab: "SETTINGS" });

    expect(screen.getByText("settings")).toBeInTheDocument();
    expect(screen.queryByText("manifest-update")).not.toBeInTheDocument();
  });

  it("shows an inactive-state note instead of the shell when the deployment has no live lease", () => {
    setup({ tab: "SHELL", leaseState: "closed" });

    expect(screen.getByText("Available when the deployment is active.")).toBeInTheDocument();
    expect(screen.queryByText("shell")).not.toBeInTheDocument();
  });

  it("waits on the skeleton instead of claiming the deployment is missing while Console still creates it", () => {
    const error = new ApiError(404, { message: "Deployment not found" }, "GET /v1/deployments/1786440078202/info → 404");
    setup({ deployment: null, error, isCreating: true });

    expect(screen.queryByText(/this deployment does not exist/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("deployment-detail-skeleton")).toBeInTheDocument();
  });

  it("shows the deployment once the chain has it even while its create is still reported as running", () => {
    setup({ isCreating: true });

    expect(screen.queryByTestId("deployment-detail-skeleton")).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });

  it("shows a not-found message when the deployment does not exist", () => {
    const error = new ApiError(404, { message: "Deployment not found" }, "GET /v1/deployments/1786440078202/info → 404");
    setup({ deployment: null, error });

    expect(screen.getByText(/this deployment does not exist/i)).toBeInTheDocument();
    expect(screen.queryByTestId("deployment-detail-skeleton")).not.toBeInTheDocument();
  });

  it("does not claim the deployment is missing when the read fails for another reason", () => {
    const error = new ApiError(500, { message: "Deployment could not be read, please retry" }, "GET /v1/deployments/1786440078202/info → 500");
    setup({ deployment: null, error });

    expect(screen.queryByText(/this deployment does not exist/i)).not.toBeInTheDocument();
  });

  it("renders the page skeleton while the deployment loads", () => {
    setup({ deployment: null });

    expect(screen.getByTestId("deployment-detail-skeleton")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("renders the page skeleton until leases resolve", () => {
    setup({ isLeasesLoaded: false });

    expect(screen.getByTestId("deployment-detail-skeleton")).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  });

  it("keeps the skeleton away when leases fail to load", () => {
    setup({ isLeasesLoaded: false, isLeasesError: true });

    expect(screen.queryByTestId("deployment-detail-skeleton")).not.toBeInTheDocument();
  });

  it("shows how to get started above the placements, from the providers and definition the page loaded", () => {
    const { DeploymentGettingStarted } = setup({ definition: { sdl: "version: '2.0'\nservices: {}" } });
    const props = DeploymentGettingStarted.mock.lastCall?.[0];

    expect(isRenderedBefore(screen.getByText("getting-started"), screen.getByText("placements"))).toBe(true);
    expect(props?.providers.map(provider => provider.owner)).toEqual(["akash1provider"]);
    expect(props?.deploymentManifest).toBe("version: '2.0'\nservices: {}");
  });

  it("hands the getting started section and the placements the leases the page loaded", () => {
    const { DeploymentGettingStarted, DeploymentPlacements } = setup();

    expect(DeploymentGettingStarted.mock.lastCall?.[0].leases.map(lease => lease.id)).toEqual(["1"]);
    expect(DeploymentPlacements.mock.lastCall?.[0].leases.map(lease => lease.id)).toEqual(["1"]);
  });

  it("hands the getting started section and the placements no leases when the lease list comes back empty", () => {
    const { DeploymentGettingStarted, DeploymentPlacements } = setup({ leases: null });

    expect(DeploymentGettingStarted.mock.lastCall?.[0].leases).toEqual([]);
    expect(DeploymentPlacements.mock.lastCall?.[0].leases).toEqual([]);
  });

  it("links getting started to the guide of the template the deployment was created from", () => {
    const { DeploymentGettingStarted } = setup({ template: buildTemplate() });

    expect(DeploymentGettingStarted.mock.lastCall?.[0].templateGuide).toMatchObject({ templateName: "ComfyUI" });
  });

  it("opens the Template tab from the getting started link", () => {
    const { DeploymentGettingStarted, DeploymentTemplateGuide } = setup({ template: buildTemplate() });

    act(() => DeploymentGettingStarted.mock.lastCall?.[0].templateGuide?.open());

    expect(screen.getByRole("tab", { name: "Template" })).toHaveAttribute("aria-selected", "true");
    expect(DeploymentTemplateGuide).toHaveBeenLastCalledWith({ template: expect.objectContaining({ name: "ComfyUI" }) }, {});
  });

  it("hands getting started no template guide for a deployment not created from a gallery template", () => {
    const { DeploymentGettingStarted } = setup();

    expect(DeploymentGettingStarted.mock.lastCall?.[0].templateGuide).toBeUndefined();
  });

  it("keeps the getting started section off the other tabs", () => {
    setup({ tab: "LOGS" });

    expect(screen.queryByText("getting-started")).not.toBeInTheDocument();
  });

  it("holds only the placements until the definition resolves, so they never render with no services", () => {
    setup({ definition: { sdl: undefined, source: "resolving" } });

    expect(screen.getByTestId("deployment-placements-skeleton")).toBeInTheDocument();
    expect(screen.queryByText("placements")).not.toBeInTheDocument();
    expect(screen.queryByText("getting-started")).not.toBeInTheDocument();
    expect(screen.queryByTestId("deployment-detail-skeleton")).not.toBeInTheDocument();
    expect(screen.getByText("detail-header")).toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });

  it("renders a tab that does not read the definition without waiting for it", () => {
    setup({ tab: "LOGS", definition: { sdl: undefined, source: "resolving" } });

    expect(screen.getByText("logs")).toBeInTheDocument();
    expect(screen.queryByTestId("deployment-detail-skeleton")).not.toBeInTheDocument();
    expect(screen.queryByTestId("deployment-placements-skeleton")).not.toBeInTheDocument();
  });

  it("redirects an in-progress deployment with no lease to the configure flow", () => {
    const { router } = setup({ leases: [] });

    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("configure"));
  });

  it("offers redeploy on the Update tab when a definition resolves", () => {
    const { redeploy, analyticsService, DeploymentUpdate } = setup({
      tab: "UPDATE",
      definition: { sdl: "version: '2.0'", name: "My Storefront", source: "api" }
    });

    DeploymentUpdate.mock.calls[0][0].onRedeploy?.();

    expect(redeploy).toHaveBeenCalledWith({ sdl: "version: '2.0'", name: "My Storefront", sourceDseq: expect.any(String) });
    expect(analyticsService.track).toHaveBeenCalledWith("redeploy_btn_clk", "Amplitude");
  });

  it("redeploys as created from the template the deployment was created from", () => {
    const { redeploy, DeploymentUpdate } = setup({
      tab: "UPDATE",
      definition: { sdl: "version: '2.0'", source: "api" },
      templateId: "akash-network-awesome-akash-comfyui"
    });

    DeploymentUpdate.mock.calls[0][0].onRedeploy?.();
    DeploymentUpdate.mock.calls[0][0].onRedeployWithNewSecrets?.();

    expect(redeploy).toHaveBeenNthCalledWith(1, expect.objectContaining({ templateId: "akash-network-awesome-akash-comfyui" }));
    expect(redeploy).toHaveBeenNthCalledWith(2, expect.objectContaining({ templateId: "akash-network-awesome-akash-comfyui" }));
  });

  it("redeploys into the project the deployment is filed in", () => {
    const { redeploy, DeploymentUpdate, useDeploymentLocationQuery } = setup({
      tab: "UPDATE",
      definition: { sdl: "version: '2.0'", source: "api" },
      filedProjectId: "storefront"
    });

    DeploymentUpdate.mock.calls[0][0].onRedeploy?.();
    DeploymentUpdate.mock.calls[0][0].onRedeployWithNewSecrets?.();

    expect(useDeploymentLocationQuery).toHaveBeenCalledWith("1786440078202", { enabled: true });
    expect(redeploy).toHaveBeenNthCalledWith(1, expect.objectContaining({ projectId: "storefront" }));
    expect(redeploy).toHaveBeenNthCalledWith(2, expect.objectContaining({ projectId: "storefront" }));
  });

  it("reads where the deployment is filed only while projects are shown", () => {
    const { useDeploymentLocationQuery } = setup({ isProjectsUiEnabled: false });

    expect(useDeploymentLocationQuery).toHaveBeenCalledWith("1786440078202", { enabled: false });
  });

  it("shows the deployment's activity on its Activity tab", () => {
    const { DeploymentActivityFeed } = setup({ tab: "ACTIVITY" });

    expect(screen.getByRole("tab", { name: "Activity", selected: true })).toBeInTheDocument();
    expect(DeploymentActivityFeed.mock.lastCall?.[0]).toEqual(expect.objectContaining({ dseq: "1786440078202" }));
  });

  it("keeps the deployment's activity off the Details tab", () => {
    const { DeploymentActivityFeed } = setup();

    expect(screen.getByRole("tab", { name: "Activity" })).toBeInTheDocument();
    expect(DeploymentActivityFeed).not.toHaveBeenCalled();
  });

  it("offers the Activity tab to a caller who only reads this deployment", () => {
    setup({ canManage: false });

    expect(screen.getByRole("tab", { name: "Activity" })).toBeInTheDocument();
  });

  it("offers no Activity tab while projects are hidden", () => {
    const { DeploymentActivityFeed } = setup({ isProjectsUiEnabled: false, tab: "ACTIVITY" });

    expect(screen.queryByRole("tab", { name: "Activity" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Details", selected: true })).toBeInTheDocument();
    expect(DeploymentActivityFeed).not.toHaveBeenCalled();
  });

  it("withholds redeploy from the Update tab when neither source holds a definition", () => {
    const { DeploymentUpdate } = setup({ tab: "UPDATE", definition: { sdl: undefined, source: "absent" } });

    expect(DeploymentUpdate.mock.calls[0][0].onRedeploy).toBeUndefined();
    expect(DeploymentUpdate.mock.calls[0][0].onRedeployWithNewSecrets).toBeUndefined();
  });

  it("withholds redeploy from the Update tab when the definition is absent despite an inspection-only api sdl", () => {
    const { DeploymentUpdate } = setup({ tab: "UPDATE", definition: { sdl: "version: '2.0' # not-self-contained", source: "absent" } });

    expect(DeploymentUpdate.mock.calls[0][0].onRedeploy).toBeUndefined();
  });

  it("seeds the configure draft from the api definition when redirecting a lease-less deployment", () => {
    const { router } = setup({ leases: [], definition: { sdl: "version: '2.0' # from-the-api", source: "api" } });

    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("draftId"));
  });

  it("seeds the configure draft with the served definition when redirecting a lease-less deployment", () => {
    const { router, createConfigureDraft } = setup({
      leases: [],
      definition: { sdl: "version: '2.0' # withheld", name: "web", source: "api" }
    });

    expect(createConfigureDraft).toHaveBeenCalledWith("version: '2.0' # withheld", { name: "web" });
    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("draftId=handed-over"));
  });

  it("redirects a lease-less deployment without a draft when the definition is absent despite an inspection-only api sdl", () => {
    const { router } = setup({ leases: [], definition: { sdl: "version: '2.0' # not-self-contained", source: "absent" } });

    expect(router.replace).toHaveBeenCalledWith(expect.not.stringContaining("draftId"));
  });

  describe("while its lease is being created", () => {
    it("shows that it is starting on the providers it chose, instead of sending the user to configure it", () => {
      const { router, DeploymentLaunchState } = setup({ leases: [], leaseCreation: leaseCreation({ status: "pending", providers: ["akash1provider"] }) });

      expect(router.replace).not.toHaveBeenCalled();
      expect(DeploymentLaunchState).toHaveBeenCalledWith(
        expect.objectContaining({ dseq: "1786440078202", launch: { phase: "starting", providers: ["akash1provider"] }, className: "mb-6" }),
        expect.anything()
      );
      expect(screen.queryByText("placements")).not.toBeInTheDocument();
    });

    it("shows a one-click deploy Console is still finding a provider for, instead of sending the user to configure it", () => {
      const { router, DeploymentLaunchState } = setup({ leases: [], leaseCreation: leaseCreation({ status: "pending", providers: [] }) });

      expect(router.replace).not.toHaveBeenCalled();
      expect(DeploymentLaunchState).toHaveBeenCalledWith(
        expect.objectContaining({ dseq: "1786440078202", launch: { phase: "finding-provider", providers: [] } }),
        expect.anything()
      );
      expect(screen.queryByText("placements")).not.toBeInTheDocument();
    });

    it("reads which deployment's activity it follows", () => {
      const { useDeploymentActivity } = setup({});

      expect(useDeploymentActivity).toHaveBeenCalledWith("1786440078202");
    });

    it("keeps the waiting state to the Details tab", () => {
      setup({ tab: "SETTINGS", leases: [], leaseCreation: leaseCreation({ status: "pending" }) });

      expect(screen.queryByText("launch-state")).not.toBeInTheDocument();
    });

    it("moves on to the placements once the lease lands", () => {
      const { DeploymentLaunchState, rerenderWith } = setup({ leases: [], leaseCreation: leaseCreation({ status: "pending" }) });
      DeploymentLaunchState.mockClear();

      rerenderWith({
        leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })],
        leaseCreation: leaseCreation({ status: "succeeded" })
      });

      expect(DeploymentLaunchState).not.toHaveBeenCalled();
      expect(screen.getByText("placements")).toBeInTheDocument();
    });

    it("waits for the activity feed before sending a lease-less deployment to configure", () => {
      const { router } = setup({ leases: [], isResolvingActivity: true });

      expect(router.replace).not.toHaveBeenCalled();
    });

    it("sends a lease-less deployment to configure once the feed shows no lease being created", () => {
      const { router, rerenderWith } = setup({ leases: [], isResolvingActivity: true });

      rerenderWith({ isResolvingActivity: false });

      expect(router.replace).toHaveBeenCalledWith(expect.stringContaining("configure"));
    });
  });

  describe("once creating its lease failed", () => {
    it("says so and offers a way back instead of sending the user to configure it", () => {
      const { router, DeploymentLaunchState } = setup({
        leases: [],
        leaseCreation: leaseCreation({ status: "failed", error: { code: "lease_not_created", message: "The lease was not created." } })
      });

      expect(router.replace).not.toHaveBeenCalled();
      expect(DeploymentLaunchState).toHaveBeenCalledWith(
        expect.objectContaining({
          launch: { phase: "failed", providers: [], recovery: "choose-provider", reason: "The lease was not created." },
          canManage: true
        }),
        expect.anything()
      );
      expect(screen.queryByText("placements")).not.toBeInTheDocument();
    });

    it("tells the failure panel when the user cannot manage the deployment, so it offers no way back", () => {
      const { DeploymentLaunchState } = setup({ leases: [], canManage: false, leaseCreation: leaseCreation({ status: "failed" }) });

      expect(DeploymentLaunchState).toHaveBeenCalledWith(expect.objectContaining({ canManage: false }), expect.anything());
      expect(screen.queryByText(/waiting for bids/)).not.toBeInTheDocument();
    });

    it("keeps the placement of a lease its provider never got the deployment for", () => {
      const leases = [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })];
      const { DeploymentLaunchState } = setup({
        leases,
        leaseCreation: leaseCreation({ status: "failed", error: { code: "manifest_not_delivered", message: "Not sent." } })
      });

      expect(DeploymentLaunchState).toHaveBeenCalledWith(
        expect.objectContaining({ leases, launch: expect.objectContaining({ recovery: "send-again" }) }),
        expect.anything()
      );
      expect(screen.getByText("placements")).toBeInTheDocument();
    });

    it("holds the failure back while an update sends the deployment to its provider again", () => {
      const { DeploymentLaunchState } = setup({
        leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "active" })],
        isUpdating: true,
        leaseCreation: leaseCreation({ status: "failed", error: { code: "manifest_not_delivered", message: "Not sent." } })
      });

      expect(DeploymentLaunchState).not.toHaveBeenCalled();
      expect(screen.getByText("placements")).toBeInTheDocument();
    });

    it("hands the failure no leases when the lease list came back empty-handed", () => {
      const { DeploymentLaunchState } = setup({ leases: null, leaseCreation: leaseCreation({ status: "failed" }) });

      expect(DeploymentLaunchState).toHaveBeenCalledWith(expect.objectContaining({ leases: [] }), expect.anything());
    });
  });

  it("does not redirect a lease-less deployment until the definition resolves", () => {
    const { router } = setup({ leases: [], definition: { sdl: undefined, source: "resolving" } });

    expect(router.replace).not.toHaveBeenCalled();
  });

  it("looks up the providers of the deployment's leases", () => {
    const { useProvidersByAddresses } = setup({
      leases: [mock<LeaseDto>({ id: "1", provider: "akash1first", state: "active" }), mock<LeaseDto>({ id: "2", provider: "akash1second", state: "closed" })]
    });

    expect(useProvidersByAddresses).toHaveBeenLastCalledWith(["akash1first", "akash1second"]);
  });

  it("looks up the providers of leases that arrive after the first render", () => {
    const { useProvidersByAddresses, rerenderWith } = setup({ leases: [mock<LeaseDto>({ id: "1", provider: "akash1first", state: "active" })] });

    rerenderWith({
      leases: [mock<LeaseDto>({ id: "1", provider: "akash1first", state: "active" }), mock<LeaseDto>({ id: "2", provider: "akash1second", state: "active" })]
    });

    expect(useProvidersByAddresses).toHaveBeenLastCalledWith(["akash1first", "akash1second"]);
  });

  it("looks up no provider while the deployment has no leases to show", () => {
    const { useProvidersByAddresses } = setup({ leases: null });

    expect(useProvidersByAddresses).toHaveBeenLastCalledWith([]);
  });

  it("reloads the leases whenever the deployment reloads", () => {
    const { refetchLeases, rerenderWith } = setup();

    rerenderWith({ deployment: mock<DeploymentDto>({ dseq: "1786440078202", state: "active", groups: [] }) });

    expect(refetchLeases).toHaveBeenCalledTimes(2);
  });

  it("orders the tabs with Update right after Details", () => {
    setup();

    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Details", "Update", "Logs", "Events", "Shell", "Activity", "Settings"]);
  });

  it("offers a Template tab right after Details once the template the deployment was created from loads", () => {
    const { useDeploymentTemplate } = setup({ template: buildTemplate() });

    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "Details",
      "Template",
      "Update",
      "Logs",
      "Events",
      "Shell",
      "Activity",
      "Settings"
    ]);
    expect(useDeploymentTemplate).toHaveBeenCalledWith("1786440078202");
  });

  it("shows the template's guide on the Template tab from the ?tab= query param", () => {
    const { DeploymentTemplateGuide } = setup({ tab: "TEMPLATE", template: buildTemplate() });

    expect(DeploymentTemplateGuide).toHaveBeenCalledWith({ template: expect.objectContaining({ id: "akash-network-awesome-akash-comfyui" }) }, {});
    expect(screen.queryByText("placements")).not.toBeInTheDocument();
  });

  it("keeps the template guide off the other tabs", () => {
    const { DeploymentTemplateGuide } = setup({ template: buildTemplate() });

    expect(screen.getByText("placements")).toBeInTheDocument();
    expect(DeploymentTemplateGuide).not.toHaveBeenCalled();
  });

  it("falls back to Details when the Template tab is asked for but the template is not there", () => {
    const { DeploymentTemplateGuide } = setup({ tab: "TEMPLATE", templateId: "akash-network-awesome-akash-removed" });

    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
    expect(DeploymentTemplateGuide).not.toHaveBeenCalled();
  });

  describe("when the deployment is built from a git repository", () => {
    it("offers a Builds tab right after Details", () => {
      const { useDeploymentApp } = setup({ app: buildApp() });

      expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual([
        "Details",
        "Builds",
        "Update",
        "Logs",
        "Events",
        "Shell",
        "Activity",
        "Settings"
      ]);
      expect(useDeploymentApp).toHaveBeenCalledWith("1786440078202");
    });

    it("shows the builds of the git deployment on the Builds tab from the ?tab= query param", () => {
      const app = buildApp();
      const { AppOverview } = setup({ app, tab: "BUILDS" });

      expect(screen.getByRole("tab", { name: "Builds", selected: true })).toBeInTheDocument();
      expect(AppOverview).toHaveBeenCalledWith({ app }, expect.anything());
      expect(screen.queryByText("placements")).not.toBeInTheDocument();
    });

    it("opens the builds of the git deployment when the Builds tab is picked", async () => {
      const app = buildApp();
      const { AppOverview } = setup({ app });

      await userEvent.click(screen.getByRole("tab", { name: "Builds" }));

      expect(window.location.search).toBe("?tab=BUILDS");
      expect(AppOverview).toHaveBeenLastCalledWith({ app }, expect.anything());
    });

    it("keeps the builds off the other tabs", () => {
      const { AppOverview } = setup({ app: buildApp() });

      expect(screen.getByText("placements")).toBeInTheDocument();
      expect(AppOverview).not.toHaveBeenCalled();
    });
  });

  it("falls back to Details when the Builds tab is asked for but the deployment is not built from a git repository", () => {
    const { AppOverview } = setup({ tab: "BUILDS" });

    expect(screen.queryByRole("tab", { name: "Builds" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Details", selected: true })).toBeInTheDocument();
    expect(AppOverview).not.toHaveBeenCalled();
  });

  describe("when the caller only views the deployment's project", () => {
    it("leaves out the tabs that update the deployment or open a shell in it", () => {
      const { useCanManageDeployment } = setup({ canManage: false });

      expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Details", "Logs", "Events", "Activity", "Settings"]);
      expect(useCanManageDeployment).toHaveBeenCalledWith("1786440078202");
    });

    it("still offers the guide of the template the deployment was created from", () => {
      setup({ canManage: false, template: buildTemplate() });

      expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Details", "Template", "Logs", "Events", "Activity", "Settings"]);
    });

    it("still offers the builds of a deployment built from a git repository", () => {
      setup({ canManage: false, app: buildApp() });

      expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Details", "Builds", "Logs", "Events", "Activity", "Settings"]);
    });

    it("offers to check the caller's access again when it could not be read", async () => {
      const { retryManagement } = setup({ canManage: false, isManagementUnreadable: true });

      expect(screen.getByText("Couldn't check whether you can manage this deployment, so its actions are hidden.")).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(retryManagement).toHaveBeenCalledTimes(1);
    });

    it("says nothing about checking access once it was read", () => {
      setup({ canManage: false });

      expect(screen.queryByText("Couldn't check whether you can manage this deployment, so its actions are hidden.")).not.toBeInTheDocument();
    });

    it("stays on a deployment that still waits for bids instead of sending the caller to accept one", () => {
      const { router } = setup({ leases: [], canManage: false });

      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.getByText("This deployment is waiting for bids. Only someone who can deploy into its project can accept one.")).toBeInTheDocument();
      expect(screen.queryByText("placements")).not.toBeInTheDocument();
    });

    it("waits for the caller's access before deciding where a deployment that waits for bids goes", () => {
      const { router } = setup({ leases: [], canManage: false, isLoadingManagement: true });

      expect(router.replace).not.toHaveBeenCalled();
      expect(screen.getByTestId("deployment-placements-skeleton")).toBeInTheDocument();
      expect(screen.queryByText(/waiting for bids/)).not.toBeInTheDocument();
    });

    it("shows the placements of a deployment that holds a lease", () => {
      setup({ canManage: false });

      expect(screen.getByText("placements")).toBeInTheDocument();
    });

    it.each(["UPDATE", "SHELL"])("falls back to Details when the url asks for the %s tab", tab => {
      setup({ tab, canManage: false });

      expect(screen.getByText("placements")).toBeInTheDocument();
      expect(screen.queryByText("structured-update")).not.toBeInTheDocument();
      expect(screen.queryByText("shell")).not.toBeInTheDocument();
    });
  });

  describe("when the tabs overflow their strip", () => {
    it("scrolls the strip to center a tab picked past its right edge", async () => {
      setup();
      const strip = screen.getByRole("tablist");
      const settings = screen.getByRole("tab", { name: "Settings" });
      placeBox(strip, { left: 10, width: 300 });
      placeBox(settings, { left: 400, width: 60 });

      await userEvent.click(settings);

      expect(strip.scrollLeft).toBe(270);
    });

    it("scrolls the strip back to center a tab picked past its left edge", async () => {
      setup({ tab: "SETTINGS" });
      const strip = screen.getByRole("tablist");
      const details = screen.getByRole("tab", { name: "Details" });
      strip.scrollLeft = 400;
      placeBox(strip, { left: 0, width: 300 });
      placeBox(details, { left: -150, width: 60 });

      await userEvent.click(details);

      expect(strip.scrollLeft).toBe(130);
    });

    it("centers the tab from the url once the strip appears after the page loads", () => {
      const placedBoxes = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("role") === "tablist") return mock<DOMRect>({ left: 0, width: 300 });
        if (this.textContent === "Shell") return mock<DOMRect>({ left: 360, width: 50 });
        return mock<DOMRect>({ left: 150, width: 0 });
      });
      onTestFinished(() => placedBoxes.mockRestore());
      const { rerenderWith } = setup({ tab: "SHELL", isLeasesLoaded: false });

      rerenderWith({ isLeasesLoaded: true });

      expect(screen.getByRole("tablist").scrollLeft).toBe(235);
    });

    function placeBox(element: HTMLElement, box: { left: number; width: number }) {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(mock<DOMRect>(box));
    }
  });

  describe("on the Update tab", () => {
    it("opens the structured editor, with the raw editor as its fallback", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE" });

      expect(screen.getByText("structured-update")).toBeInTheDocument();
      render(<>{DeploymentUpdate.mock.calls[0][0].fallback}</>);
      expect(screen.getByText("manifest-update")).toBeInTheDocument();
    });

    it("hands the editor the definition the page resolved", () => {
      const { DeploymentUpdate } = setup({
        tab: "UPDATE",
        definition: { sdl: "version: '2.0'", source: "api", manifestVersion: "cmVjb3JkZWQ=" }
      });

      expect(DeploymentUpdate.mock.calls[0][0].definition).toMatchObject({ sdl: "version: '2.0'", source: "api", manifestVersion: "cmVjb3JkZWQ=" });
    });

    it("offers the editor a redeploy of the resolved definition", () => {
      const { DeploymentUpdate, redeploy } = setup({ tab: "UPDATE", definition: { sdl: "version: '2.0'", source: "api" } });

      DeploymentUpdate.mock.calls[0][0].onRedeploy?.();

      expect(redeploy).toHaveBeenCalledWith(expect.objectContaining({ sdl: "version: '2.0'" }));
    });

    it("offers the editor a redeploy that leaves the stored secrets behind, for when they can no longer be read", () => {
      const { DeploymentUpdate, redeploy, analyticsService } = setup({
        tab: "UPDATE",
        definition: { sdl: "version: '2.0'", source: "api", name: "My Storefront" }
      });

      DeploymentUpdate.mock.calls[0][0].onRedeployWithNewSecrets?.();

      expect(redeploy).toHaveBeenCalledWith({ sdl: "version: '2.0'", name: "My Storefront" });
      expect(analyticsService.track).toHaveBeenCalledWith("redeploy_btn_clk", "Amplitude");
    });

    it("offers the editor Save as template only with template_marketplace on", () => {
      const withFlag = setup({ tab: "UPDATE", isTemplateMarketplaceEnabled: true, definition: { sdl: "version: '2.0'", source: "api" } });

      expect(withFlag.DeploymentUpdate.mock.calls[0][0].onSaveAsTemplate).toBeInstanceOf(Function);
    });

    it("offers no Save as template to a member who only reads deployments", () => {
      const { DeploymentUpdate } = setup({
        tab: "UPDATE",
        isTemplateMarketplaceEnabled: true,
        canChangeDeployments: false,
        definition: { sdl: "version: '2.0'", source: "api" }
      });

      expect(DeploymentUpdate.mock.calls[0][0].onSaveAsTemplate).toBeUndefined();
    });

    it("offers the editor no Save as template without template_marketplace", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE", definition: { sdl: "version: '2.0'", source: "api" } });

      expect(DeploymentUpdate.mock.calls[0][0].onSaveAsTemplate).toBeUndefined();
    });

    it("offers the editor no Save as template when neither source holds a definition", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE", isTemplateMarketplaceEnabled: true, definition: { sdl: undefined, source: "absent" } });

      expect(DeploymentUpdate.mock.calls[0][0].onSaveAsTemplate).toBeUndefined();
    });

    it("opens template mode on the stored SDL, linked back to the deployment and filed in its project", () => {
      const { DeploymentUpdate, saveAsTemplate } = setup({
        tab: "UPDATE",
        isTemplateMarketplaceEnabled: true,
        filedProjectId: "storefront",
        definition: { sdl: "version: '2.0' # stored", name: "My Storefront", source: "api" }
      });

      DeploymentUpdate.mock.calls[0][0].onSaveAsTemplate?.();

      expect(saveAsTemplate).toHaveBeenCalledWith({ sdl: "version: '2.0' # stored", name: "My Storefront", projectId: "storefront", dseq: "1786440078202" });
    });

    it("hands the editor the providers the page loaded", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE" });

      expect(DeploymentUpdate.mock.calls[0][0].providers.map(provider => provider.owner)).toEqual(["akash1provider"]);
    });

    it("hands the editor no providers until they load", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE", providers: undefined });

      expect(DeploymentUpdate.mock.calls[0][0].providers).toEqual([]);
    });

    it("tells the editor while the gpus the console read are still loading", () => {
      const { DeploymentUpdate } = setup({ tab: "UPDATE", isLoadingLeaseGpus: true });

      expect(DeploymentUpdate.mock.calls[0][0].isLoadingLeaseGpus).toBe(true);
    });

    it("stays off the page while another tab is open", () => {
      setup({ tab: "LOGS" });

      expect(screen.queryByText("structured-update")).not.toBeInTheDocument();
    });

    it("waits for the leases before opening the editor", () => {
      setup({ tab: "UPDATE", leases: null });

      expect(screen.queryByText("structured-update")).not.toBeInTheDocument();
    });

    it("keeps the raw editor off the page while the structured editor renders", () => {
      setup({ tab: "UPDATE" });

      expect(screen.queryByText("manifest-update")).not.toBeInTheDocument();
    });

    it("reloads the deployment once the raw editor closes", async () => {
      const { DeploymentUpdate, refetchDeployment } = setup({ tab: "UPDATE" });
      render(<>{DeploymentUpdate.mock.calls[0][0].fallback}</>);

      await userEvent.click(screen.getByRole("button", { name: "close-manifest-editor" }));

      expect(refetchDeployment).toHaveBeenCalled();
    });
  });

  describe("when this tab deployed the deployment", () => {
    it("asks how deploying it went once its lease is live", () => {
      const { DeploymentOutcomePrompt } = setup({ recordedOutcome: { outcome: "unknown" }, definition: { name: "sdxl-image-api" } });

      expect(DeploymentOutcomePrompt.mock.lastCall?.[0]).toMatchObject({
        dseq: "1786440078202",
        outcome: { outcome: "live" },
        deploymentName: "sdxl-image-api"
      });
    });

    it("asks where it broke down when its lease closed within the first hour", () => {
      const { DeploymentOutcomePrompt } = setup({
        recordedOutcome: { outcome: "live" },
        deployment: mock<DeploymentDto>({ dseq: "1786440078202", state: "active", groups: [], createdAt: 1000 }),
        leases: [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: "closed", closedOn: "1200" })]
      });

      expect(DeploymentOutcomePrompt.mock.lastCall?.[0]).toMatchObject({ outcome: { outcome: "failed", failureReason: LEASE_CLOSED_EARLY_REASON } });
    });
  });

  it("asks nothing about a deployment this tab did not deploy", () => {
    const { DeploymentOutcomePrompt } = setup();

    expect(DeploymentOutcomePrompt.mock.lastCall?.[0]).toMatchObject({ dseq: "1786440078202", outcome: undefined, deploymentName: undefined });
  });

  it("joins the gpus the console recorded onto the lease they were recorded for, even when they arrive after the leases", () => {
    const { DeploymentDetailHeader, rerenderWithLeaseGpus } = setup({ leases: [gpuLease()] });

    rerenderWithLeaseGpus({ "1/1/akash1provider": { detectedGpus: DETECTED_GPUS, offeredGpus: OFFERED_GPUS } });

    expect(DeploymentDetailHeader.mock.lastCall?.[0].leases).toEqual([expect.objectContaining({ detectedGpus: DETECTED_GPUS, offeredGpus: OFFERED_GPUS })]);
  });

  it("hands its views the same leases across a render that changed nothing, so the logs and shell keep the lease picked", () => {
    const recorded = { "1/1/akash1provider": { detectedGpus: DETECTED_GPUS } };
    const { DeploymentDetailHeader, rerenderWithLeaseGpus } = setup({ leases: [gpuLease()], leaseGpus: recorded });
    const before = DeploymentDetailHeader.mock.lastCall?.[0].leases;

    rerenderWithLeaseGpus(recorded);

    expect(DeploymentDetailHeader.mock.lastCall?.[0].leases).toBe(before);
  });

  it("tells the header and the placements while the gpus the console read are still loading", () => {
    const { DeploymentDetailHeader, DeploymentPlacements } = setup({ isLoadingLeaseGpus: true });

    expect(DeploymentDetailHeader.mock.lastCall?.[0].isLoadingLeaseGpus).toBe(true);
    expect(DeploymentPlacements.mock.lastCall?.[0].isLoadingLeaseGpus).toBe(true);
  });

  function gpuLease() {
    return mock<LeaseDto>({ id: "1", provider: "akash1provider", gseq: 1, oseq: 1, state: "active", gpuAmount: 1 });
  }

  function isRenderedBefore(earlier: Element, later: Element) {
    return Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  function setup(input?: {
    deployment?: DeploymentDto | null;
    leases?: LeaseDto[] | null;
    isLeasesLoaded?: boolean;
    isLeasesError?: boolean;
    error?: Error | null;
    tab?: string;
    leaseState?: string;
    definition?: Partial<DeploymentDefinition>;
    isProjectsUiEnabled?: boolean;
    filedProjectId?: string;
    providers?: ApiProviderList[];
    leaseGpus?: LeaseGpusByLease;
    isLoadingLeaseGpus?: boolean;
    canManage?: boolean;
    isLoadingManagement?: boolean;
    isManagementUnreadable?: boolean;
    leaseCreation?: Activity;
    isResolvingActivity?: boolean;
    isUpdating?: boolean;
    isCreating?: boolean;
    template?: TemplateOutput;
    templateId?: string;
    recordedOutcome?: RecordedDeploymentOutcome;
    isTemplateMarketplaceEnabled?: boolean;
    canChangeDeployments?: boolean;
    app?: App;
  }) {
    const deployment = input && "deployment" in input ? input.deployment : mock<DeploymentDto>({ dseq: "1786440078202", state: "active", groups: [] });
    const leases = input && "leases" in input ? input.leases : [mock<LeaseDto>({ id: "1", provider: "akash1provider", state: input?.leaseState ?? "active" })];
    const providers = input && "providers" in input ? input.providers : [mock<ApiProviderList>({ owner: "akash1provider" })];
    const refetchDeployment = vi.fn();

    const analyticsService = mock<ReturnType<typeof DEPENDENCIES.useServices>["analyticsService"]>();
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>();

    const useServices: typeof DEPENDENCIES.useServices = () =>
      mock<ReturnType<typeof DEPENDENCIES.useServices>>({
        analyticsService
      });
    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ address: "akash1test" });
    const useRouter: typeof DEPENDENCIES.useRouter = () => router;
    const searchParams = new URLSearchParams(input?.tab ? `tab=${input.tab}` : "");
    const useSearchParams: typeof DEPENDENCIES.useSearchParams = () => searchParams as unknown as ReturnType<typeof DEPENDENCIES.useSearchParams>;
    let currentDeployment = deployment;
    const useDeploymentDetail: typeof DEPENDENCIES.useDeploymentDetail = () =>
      mock<ReturnType<typeof DEPENDENCIES.useDeploymentDetail>>({
        data: currentDeployment,
        isFetching: false,
        error: input?.error ?? null,
        refetch: refetchDeployment
      });
    const refetchLeases = vi.fn();
    const leaseList = Object.assign(mock<ReturnType<typeof DEPENDENCIES.useDeploymentLeaseList>>(), {
      refetch: refetchLeases,
      data: leases,
      isLoading: false,
      isSuccess: input?.isLeasesLoaded ?? true,
      isError: input?.isLeasesError ?? false
    });
    const useDeploymentLeaseList: typeof DEPENDENCIES.useDeploymentLeaseList = () => leaseList;
    let leaseGpus = input?.leaseGpus ?? {};
    const useLeaseGpus: typeof DEPENDENCIES.useLeaseGpus = () => ({ byLease: leaseGpus, isLoading: input?.isLoadingLeaseGpus ?? false });
    const resolvedProviders = providers ?? [];
    const useProvidersByAddresses = vi.fn(() => ({ data: resolvedProviders, isLoading: false, isFetching: false }));
    const redeploy = vi.fn();
    const useRedeploy: typeof DEPENDENCIES.useRedeploy = () => redeploy;
    const saveAsTemplate = vi.fn();
    const useSaveAsTemplate: typeof DEPENDENCIES.useSaveAsTemplate = () => saveAsTemplate;
    const useFlag: typeof DEPENDENCIES.useFlag = flag => flag === "template_marketplace" && !!input?.isTemplateMarketplaceEnabled;
    const definition: DeploymentDefinition = { sdl: "version: '2.0'", name: undefined, source: "local", ...input?.definition };
    const useDeploymentDefinition: typeof DEPENDENCIES.useDeploymentDefinition = () => definition;

    const DeploymentDetailHeader = vi.fn<(props: { leases?: LeaseDto[] | null; isLoadingLeaseGpus?: boolean }) => ReactElement>(() => <div>detail-header</div>);
    const ReclamationBanner = vi.fn(() => <div>reclamation-banner</div>);
    const DeploymentPlacements = vi.fn<(props: DeploymentPlacementsProps) => ReactElement>(() => <div>placements</div>);
    const DeploymentGettingStarted = vi.fn<(props: DeploymentGettingStartedProps) => ReactElement>(() => <div>getting-started</div>);
    const DeploymentActivityFeed = vi.fn<typeof DEPENDENCIES.DeploymentActivityFeed>(() => <div>activity</div>);
    const DeploymentLogs = vi.fn(() => <div>logs</div>);
    const DeploymentLeaseShell = vi.fn(() => <div>shell</div>);
    const ManifestUpdate = vi.fn(({ closeManifestEditor }: { closeManifestEditor: () => void; onRedeploy?: () => void }) => (
      <div>
        manifest-update
        <button onClick={closeManifestEditor}>close-manifest-editor</button>
      </div>
    ));
    const DeploymentSettings = vi.fn(() => <div>settings</div>);
    const DeploymentUpdate = vi.fn((_props: DeploymentUpdateProps) => <div>structured-update</div>);
    const createConfigureDraft = vi.fn<typeof DEPENDENCIES.createConfigureDraft>(() => "handed-over");
    const useOpenDeploymentInItsOrganization = vi.fn<typeof DEPENDENCIES.useOpenDeploymentInItsOrganization>();
    const useDeploymentLocationQuery = vi.fn<typeof DEPENDENCIES.useDeploymentLocationQuery>(() =>
      mock<ReturnType<typeof DEPENDENCIES.useDeploymentLocationQuery>>({
        data: input?.filedProjectId ? mock<DeploymentLocation>({ projectId: input.filedProjectId }) : null
      })
    );
    const retryManagement = vi.fn();
    const useCanManageDeployment = vi.fn((_dseq: string) => ({
      canManage: input?.canManage ?? true,
      isLoading: input?.isLoadingManagement ?? false,
      isError: input?.isManagementUnreadable ?? false,
      retry: retryManagement
    }));
    let currentLeaseCreation = input?.leaseCreation;
    let isResolvingActivity = input?.isResolvingActivity ?? false;
    const useDeploymentActivity = vi.fn<typeof DEPENDENCIES.useDeploymentActivity>(() => ({
      isCreating: input?.isCreating ?? false,
      isClosing: false,
      isUpdating: input?.isUpdating ?? false,
      leaseCreation: currentLeaseCreation,
      isResolving: isResolvingActivity
    }));
    const DeploymentLaunchState = vi.fn(() => <div>launch-state</div>);
    const useDeploymentTemplate = vi.fn<typeof DEPENDENCIES.useDeploymentTemplate>(() => ({
      templateId: input?.templateId ?? input?.template?.id,
      template: input?.template,
      templateVersion: undefined
    }));
    const DeploymentTemplateGuide = vi.fn(() => <div>template-guide</div>);
    const useDeploymentApp = vi.fn<typeof DEPENDENCIES.useDeploymentApp>(() => input?.app);
    const AppOverview = vi.fn<typeof DEPENDENCIES.AppOverview>(() => <div>app-overview</div>);
    const DeploymentOutcomePrompt = vi.fn<typeof DEPENDENCIES.DeploymentOutcomePrompt>(() => null);
    const useDeploymentOutcomes: typeof DEPENDENCIES.useDeploymentOutcomes = () => ({
      outcomes: input?.recordedOutcome ? { "1786440078202": input.recordedOutcome } : ({} as Record<string, RecordedDeploymentOutcome>),
      recordOutcome: vi.fn(),
      markPrompted: vi.fn()
    });

    const dependencies = MockComponents(DEPENDENCIES, {
      useServices,
      useWallet,
      useRouter,
      useSearchParams,
      useRedeploy,
      useSaveAsTemplate,
      useFlag,
      useDeploymentDefinition,
      useDeploymentTemplate,
      useDeploymentApp,
      AppOverview,
      useDeploymentActivity,
      useDeploymentDetail,
      useDeploymentLeaseList,
      useLeaseGpus,
      useProvidersByAddresses,
      useCanManageDeployment,
      DeploymentDetailHeader,
      DeploymentLaunchState,
      ReclamationBanner,
      DeploymentPlacements,
      DeploymentGettingStarted,
      DeploymentActivityFeed,
      DeploymentLogs,
      DeploymentLeaseShell,
      ManifestUpdate,
      DeploymentSettings,
      DeploymentTemplateGuide,
      DeploymentUpdate,
      createConfigureDraft,
      useProjectsUi: () =>
        mock<ReturnType<typeof DEPENDENCIES.useProjectsUi>>({
          isEnabled: input?.isProjectsUiEnabled ?? true,
          canChangeDeployments: input?.canChangeDeployments ?? true
        }),
      useDeploymentLocationQuery,
      useOpenDeploymentInItsOrganization,
      useDeploymentOutcomes,
      DeploymentOutcomePrompt
    });
    const { rerender } = render(<DeploymentDetail dseq="1786440078202" dependencies={dependencies} />);

    return {
      router,
      analyticsService,
      redeploy,
      saveAsTemplate,
      createConfigureDraft,
      useOpenDeploymentInItsOrganization,
      useDeploymentLocationQuery,
      ManifestUpdate,
      DeploymentUpdate,
      refetchDeployment,
      DeploymentDetailHeader,
      DeploymentPlacements,
      DeploymentGettingStarted,
      DeploymentActivityFeed,
      DeploymentLaunchState,
      DeploymentTemplateGuide,
      DeploymentOutcomePrompt,
      useDeploymentTemplate,
      useDeploymentApp,
      AppOverview,
      useDeploymentActivity,
      useProvidersByAddresses,
      useCanManageDeployment,
      retryManagement,
      refetchLeases,
      rerenderWithLeaseGpus(next: LeaseGpusByLease) {
        leaseGpus = next;
        rerender(<DeploymentDetail dseq="1786440078202" dependencies={dependencies} />);
      },
      rerenderWith(next: {
        deployment?: DeploymentDto;
        leases?: LeaseDto[];
        isLeasesLoaded?: boolean;
        leaseCreation?: Activity;
        isResolvingActivity?: boolean;
      }) {
        currentDeployment = next.deployment ?? currentDeployment;
        currentLeaseCreation = next.leaseCreation ?? currentLeaseCreation;
        isResolvingActivity = next.isResolvingActivity ?? isResolvingActivity;
        if (next.leases) Object.assign(leaseList, { data: next.leases });
        if (next.isLeasesLoaded !== undefined) Object.assign(leaseList, { isSuccess: next.isLeasesLoaded });
        rerender(<DeploymentDetail dseq="1786440078202" dependencies={dependencies} />);
      }
    };
  }
});

function buildTemplate(): TemplateOutput {
  return mock<TemplateOutput>({ id: "akash-network-awesome-akash-comfyui", name: "ComfyUI" });
}

function leaseCreation(input: { status: Activity["status"]; providers?: string[]; error?: { code: string; message: string } }): Activity {
  return buildActivity({ type: "lease_create", status: input.status, meta: { dseq: "1786440078202", providers: input.providers, error: input.error } });
}
