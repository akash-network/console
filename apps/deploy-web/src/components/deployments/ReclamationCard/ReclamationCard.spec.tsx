import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { CloseOutcome } from "@src/hooks/useCloseDeployment/useCloseDeployment";
import type { DeploymentDefinition } from "@src/hooks/useDeploymentDefinition/useDeploymentDefinition";
import type { LeaseDto } from "@src/types/deployment";
import type { LeaseRecoveryCause } from "./ReclamationCard";
import { DEPENDENCIES, ReclamationCard } from "./ReclamationCard";

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe("ReclamationCard", () => {
  it("shows the provider close reason as the title", () => {
    setup({ reason: "lease_closed_reason_unstable" });
    expect(screen.getByText("Closed by provider (workloads unstable)")).toBeInTheDocument();
  });

  it("titles the card by the reclamation reason over the lease close reason", () => {
    setup({ reason: "lease_closed_reason_unstable", reclamation: { reason: "lease_closed_reason_decommission" } });
    expect(screen.getByText("Closed by provider (decommissioned)")).toBeInTheDocument();
  });

  it("titles the card by the lease close reason when the lease carries no reclamation", () => {
    setup({ reason: "lease_closed_reason_manifest_timeout", reclamation: undefined });
    expect(screen.getByText("Closed by provider (manifest timeout)")).toBeInTheDocument();
  });

  it("offers Close + Redeploy and no restart control", () => {
    setup({ definition: { sdl: "version: 2.0" } });

    expect(screen.getByRole("button", { name: "Close & refund" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /restart/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /resume/i })).not.toBeInTheDocument();
  });

  it("offers neither close nor redeploy to a caller who only views the deployment's project", () => {
    const { useCanManageDeployment } = setup({ canManage: false });

    expect(screen.getByText("Closed by provider (workloads unstable)")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close & refund" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Redeploy" })).not.toBeInTheDocument();
    expect(useCanManageDeployment).toHaveBeenCalledWith("123");
    expect(screen.getByText(/Ask someone who can deploy into this project to redeploy or close it./)).toBeInTheDocument();
    expect(screen.queryByText(/Redeploy to get back online, or close it to recover any unused funds./)).not.toBeInTheDocument();
  });

  it("tells a caller who manages the deployment to redeploy or close it", () => {
    setup({});

    expect(screen.getByText(/Redeploy to get back online, or close it to recover any unused funds./)).toBeInTheDocument();
    expect(screen.queryByText(/Ask someone who can deploy into this project to redeploy or close it./)).not.toBeInTheDocument();
  });

  describe("when the provider is not responding", () => {
    it("names the outage instead of a close reason", () => {
      setup({ cause: "unreachable" });

      expect(screen.getByText("Provider not responding")).toBeInTheDocument();
      expect(screen.queryByText("Closed by provider (workloads unstable)")).not.toBeInTheDocument();
    });

    it("says the services may be down and to move them if the outage lasts", () => {
      setup({ cause: "unreachable" });

      expect(
        screen.getByText(
          "Console can't reach this provider, so it can't show the status, logs or URLs of these services, and they may be down. Short outages often clear on their own. If it lasts, close this deployment to get the remaining funds back and redeploy it on another provider."
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(/stopped by the provider/)).not.toBeInTheDocument();
    });

    it("offers Close + Redeploy", () => {
      setup({ cause: "unreachable" });

      expect(screen.getByRole("button", { name: "Close & refund" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Redeploy" })).toBeInTheDocument();
    });

    it("tells a caller who only views the project to ask someone who can deploy", () => {
      setup({ cause: "unreachable", canManage: false });

      expect(screen.getByText(/they may be down\. Ask someone who can deploy into this project to redeploy or close it\./)).toBeInTheDocument();
      expect(screen.queryByText(/Short outages often clear on their own/)).not.toBeInTheDocument();
    });
  });

  it("explains that the provider stopped a reclaimed deployment", () => {
    setup({});

    expect(
      screen.getByText(
        "This deployment was stopped by the provider, so it's no longer running. Redeploy to get back online, or close it to recover any unused funds."
      )
    ).toBeInTheDocument();
  });

  it("keeps telling the caller to redeploy or close while their access is still being read", () => {
    setup({ canManage: false, isLoadingManagement: true });

    expect(screen.getByText(/Redeploy to get back online, or close it to recover any unused funds./)).toBeInTheDocument();
  });

  it("redeploys with the resolved sdl and name when Redeploy is clicked", async () => {
    const { redeploy } = setup({ definition: { sdl: "version: 2.0", name: "my-app" } });

    await userEvent.click(screen.getByRole("button", { name: "Redeploy" }));

    expect(redeploy).toHaveBeenCalledWith({ sdl: "version: 2.0", name: "my-app", sourceDseq: expect.any(String) });
  });

  it("redeploys from the api definition on a device holding no local copy", async () => {
    const { redeploy } = setup({ definition: { sdl: "version: 2.0 # from-the-api", name: undefined, source: "api" } });

    await userEvent.click(screen.getByRole("button", { name: "Redeploy" }));

    expect(redeploy).toHaveBeenCalledWith({ sdl: "version: 2.0 # from-the-api", name: undefined, sourceDseq: expect.any(String) });
  });

  it("falls back to a 'new SDL' link when neither source holds a definition", () => {
    setup({ definition: { sdl: undefined, source: "absent" } });

    expect(screen.getByRole("link", { name: "Start a new deployment" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Redeploy" })).not.toBeInTheDocument();
  });

  it("falls back to a 'new SDL' link when the definition is absent despite an inspection-only api sdl", () => {
    setup({ definition: { sdl: "version: 2.0 # not-self-contained", source: "absent" } });

    expect(screen.getByRole("link", { name: "Start a new deployment" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Redeploy" })).not.toBeInTheDocument();
  });

  it("offers Redeploy disabled rather than the link while the definition is resolving", () => {
    setup({ definition: { sdl: undefined, source: "resolving" } });

    expect(screen.getByRole("button", { name: "Redeploy" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Start a new deployment" })).not.toBeInTheDocument();
  });

  it("closes the deployment when confirmed and refreshes once the close has landed", async () => {
    const onClosed = vi.fn();
    const { closeDeployment, confirm } = setup({ isConfirmed: true, outcome: "closed", onClosed });

    await userEvent.click(screen.getByRole("button", { name: "Close & refund" }));

    await waitFor(() => expect(onClosed).toHaveBeenCalled());
    expect(confirm.closeDeploymentConfirm).toHaveBeenCalledWith(["123"]);
    expect(closeDeployment).toHaveBeenCalledWith("123");
  });

  it("leaves the refresh to the activity host while the close runs in the background", async () => {
    const onClosed = vi.fn();
    const { closeDeployment } = setup({ isConfirmed: true, outcome: "closing", onClosed });

    await userEvent.click(screen.getByRole("button", { name: "Close & refund" }));

    await waitFor(() => expect(closeDeployment).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Close & refund" })).toBeEnabled());
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("survives a close that lands with nothing to refresh", async () => {
    const { closeDeployment } = setup({ isConfirmed: true, outcome: "closed" });

    await userEvent.click(screen.getByRole("button", { name: "Close & refund" }));

    await waitFor(() => expect(closeDeployment).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Close & refund" })).toBeEnabled());
  });

  it("keeps close disabled while the request to close is on its way", async () => {
    setup({ isConfirmed: true, closeNeverAnswers: true });

    await userEvent.click(screen.getByRole("button", { name: "Close & refund" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Loading..." })).toBeDisabled());
  });

  it("does not close when the confirmation is declined", async () => {
    const { closeDeployment, confirm } = setup({ isConfirmed: false });

    await userEvent.click(screen.getByRole("button", { name: "Close & refund" }));

    await waitFor(() => expect(confirm.closeDeploymentConfirm).toHaveBeenCalled());
    expect(closeDeployment).not.toHaveBeenCalled();
  });

  it("shows the close as under way and keeps it disabled while it runs in the background", () => {
    setup({ closingDseqs: ["123"] });

    expect(screen.getByRole("button", { name: "Closing…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Close & refund" })).not.toBeInTheDocument();
  });

  it("keeps close available while only other deployments are closing", () => {
    setup({ closingDseqs: ["42"] });

    expect(screen.getByRole("button", { name: "Close & refund" })).toBeEnabled();
  });

  function setup(
    input: {
      reason?: string;
      cause?: LeaseRecoveryCause;
      reclamation?: LeaseDto["reclamation"];
      definition?: Partial<DeploymentDefinition>;
      isConfirmed?: boolean;
      outcome?: CloseOutcome;
      closeNeverAnswers?: boolean;
      closingDseqs?: string[];
      onClosed?: () => void;
      canManage?: boolean;
      isLoadingManagement?: boolean;
    } = {}
  ) {
    const closeDeployment = input.closeNeverAnswers
      ? vi.fn(() => new Promise<CloseOutcome>(() => undefined))
      : vi.fn(async () => input.outcome ?? ("closing" as const));

    const confirm = mock<ReturnType<typeof DEPENDENCIES.useManagedDeploymentConfirm>>();
    confirm.closeDeploymentConfirm.mockResolvedValue(input.isConfirmed ?? true);

    const definition: DeploymentDefinition = { sdl: "version: 2.0", name: undefined, source: "local", ...input.definition };
    const redeploy = vi.fn();

    const useCloseDeployment: typeof DEPENDENCIES.useCloseDeployment = () => closeDeployment;
    const useClosingDeployments: typeof DEPENDENCIES.useClosingDeployments = () => new Set(input.closingDseqs ?? []);
    const useManagedDeploymentConfirm: typeof DEPENDENCIES.useManagedDeploymentConfirm = () => confirm;
    const useDeploymentDefinition: typeof DEPENDENCIES.useDeploymentDefinition = () => definition;
    const useRedeploy: typeof DEPENDENCIES.useRedeploy = () => redeploy;
    const useNewDeploymentUrl: typeof DEPENDENCIES.useNewDeploymentUrl = () => () => "/new-deployment";
    const useCanManageDeployment = vi.fn((_dseq: string) => ({
      canManage: input.canManage ?? true,
      isLoading: input.isLoadingManagement ?? false,
      isError: false,
      retry: vi.fn()
    }));

    const lease = mock<LeaseDto>({
      id: "1",
      owner: "akash1owner",
      provider: "provider1",
      dseq: "123",
      gseq: 1,
      oseq: 1,
      state: "closed",
      price: { denom: "uakt", amount: "100" },
      reason: input.reason ?? "lease_closed_reason_unstable",
      reclamation: input.reclamation
    });

    render(
      <ReclamationCard
        lease={lease}
        dseq="123"
        cause={input.cause}
        onClosed={input.onClosed}
        dependencies={MockComponents(DEPENDENCIES, {
          useCloseDeployment,
          useClosingDeployments,
          useManagedDeploymentConfirm,
          useDeploymentDefinition,
          useRedeploy,
          useNewDeploymentUrl,
          useCanManageDeployment
        })}
      />
    );

    return { closeDeployment, confirm, redeploy, useCanManageDeployment };
  }
});
