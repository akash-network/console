import { mock } from "@akashnetwork/dev-config/test/mock";
import type { ConsoleCloseReason } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "bun:test";

import type { DeploymentGroup, LeaseDto } from "@src/types/deployment";
import type { WorkloadStatus } from "./DeploymentPlacements/placementModel";
import { DEPENDENCIES, DeploymentStatusBadge, getDeploymentStatus } from "./DeploymentStatusBadge";

import { render, screen } from "@testing-library/react";

describe("DeploymentStatusBadge", () => {
  it("renders 'Running' for the active state", () => {
    setup({ state: "active" });

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("renders 'Closed' for the closed state", () => {
    setup({ state: "closed" });

    expect(screen.getByText("Closed")).toBeInTheDocument();
  });

  it("falls back to the raw state label for unknown states", () => {
    setup({ state: "paused" });

    expect(screen.getByText("paused")).toBeInTheDocument();
  });

  it("reports a deployment whose close is running in the background as closing", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], isClosing: true });

    expect(screen.getByText("Closing")).toBeInTheDocument();
  });

  it("drops the reclamation countdown from a deployment that is closing", () => {
    const deadlineInOneDay = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    const { CustomTooltip } = setup({
      state: "active",
      leases: [mock<LeaseDto>({ state: "reclaiming", reclamation: { deadline: deadlineInOneDay } })],
      isClosing: true
    });

    expect(screen.getByText("Closing")).toBeInTheDocument();
    expect(screen.queryByText("Closes in 24 hours.")).not.toBeInTheDocument();
    expect(CustomTooltip).not.toHaveBeenCalled();
  });

  it("reports a deployment as closed once it is, even before its close is reported done", () => {
    setup({ state: "closed", isClosing: true });

    expect(screen.getByText("Closed")).toBeInTheDocument();
  });

  it("reports a deployment whose update is being applied in the background as updating", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], isUpdating: true });

    expect(screen.getByText("Updating")).toBeInTheDocument();
  });

  it("reports a deployment that is closing as closing, even with an update still being applied", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], isClosing: true, isUpdating: true });

    expect(screen.getByText("Closing")).toBeInTheDocument();
  });

  it("reports a deployment as closed once it is, even with an update still being applied", () => {
    setup({ state: "closed", isUpdating: true });

    expect(screen.getByText("Closed")).toBeInTheDocument();
  });

  it("keeps reporting 'Running' while a lease is still live", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })] });

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("reports a lease in its reclamation grace period as reclaiming rather than running", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "reclaiming" })] });

    expect(screen.getByText("Reclaiming")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("reports reclaiming even when another placement is still healthy", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" }), mock<LeaseDto>({ state: "reclaiming" })] });

    expect(screen.getByText("Reclaiming")).toBeInTheDocument();
  });

  it("counts the whole deployment down when only one of several placements is being reclaimed", () => {
    const deadlineInOneDay = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    setup({
      state: "active",
      leases: [mock<LeaseDto>({ state: "active" }), mock<LeaseDto>({ state: "reclaiming", reclamation: { deadline: deadlineInOneDay } })]
    });

    expect(screen.getByText("Closes in 24 hours.")).toBeInTheDocument();
  });

  it("reports why the lease closed instead of 'Running' when the deployment is still active on chain", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_decommission" })] });

    expect(screen.getByText("Closed by provider (decommissioned)")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("reports a provider-reclaimed lease whose reason did not classify", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "closed", reason: undefined, group: mock<DeploymentGroup>({ state: "paused" }) })] });

    expect(screen.getByText("Closed by provider")).toBeInTheDocument();
  });

  it("names Console as the one who closed a deployment it closed with the owner's wallet", () => {
    setup({ state: "closed", leases: [mock<LeaseDto>({ state: "closed", reason: "lease_closed_owner" })], consoleCloseReason: "provider_unreachable" });

    expect(screen.getByText("Closed by Console")).toBeInTheDocument();
    expect(screen.queryByText("Closed by you")).not.toBeInTheDocument();
  });

  it("ignores an empty lease list and reports the deployment state", () => {
    setup({ state: "active", leases: [] });

    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("reports a live deployment as spinning up until its provider reports a ready replica for every service", () => {
    setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], workload: "starting" });

    expect(screen.getByText("Spinning up")).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  describe("when summarised", () => {
    it("shortens a provider reason to who closed the lease, keeping the full reason on hover", () => {
      setup({ state: "active", leases: [mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_decommission" })], isSummarized: true });

      expect(screen.getByText("Closed by provider")).toBeInTheDocument();
      expect(screen.getByText("Closed by provider (decommissioned)")).toBeInTheDocument();
    });

    it("shortens an insufficient funds close to 'Out of funds'", () => {
      setup({ state: "closed", leases: [mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_insufficient_funds" })], isSummarized: true });

      expect(screen.getByText("Out of funds")).toBeInTheDocument();
    });

    it("leaves a label that needs no shortening without a redundant tooltip", () => {
      const { CustomTooltip } = setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], isSummarized: true });

      expect(screen.getByText("Running")).toBeInTheDocument();
      expect(CustomTooltip).not.toHaveBeenCalled();
    });

    it("still names a lease being reclaimed", () => {
      setup({ state: "active", leases: [mock<LeaseDto>({ state: "reclaiming" })], isSummarized: true });

      expect(screen.getByText("Reclaiming")).toBeInTheDocument();
    });

    it("names a provider that is not responding in full, without a tooltip", () => {
      const { CustomTooltip } = setup({ state: "active", leases: [mock<LeaseDto>({ state: "active" })], workload: "unreachable", isSummarized: true });

      expect(screen.getByText("Provider not responding")).toBeInTheDocument();
      expect(CustomTooltip).not.toHaveBeenCalled();
    });

    it("moves how long a reclaimed workload has left onto the badge instead of a second line", () => {
      const deadlineInOneDay = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
      setup({ state: "active", leases: [mock<LeaseDto>({ state: "reclaiming", reclamation: { deadline: deadlineInOneDay } })], isSummarized: true });

      expect(screen.getByText("Reclaiming")).toBeInTheDocument();
      expect(screen.getByText("Closes in 24 hours.")).toBeInTheDocument();
    });
  });

  describe(getDeploymentStatus.name, () => {
    it("warns instead of alarming when the lease is closed but the deployment is still open", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_decommission" })]);

      expect(status.tone).toBe("warning");
    });

    it("alarms when the deployment itself is closed", () => {
      const status = getDeploymentStatus("closed", [mock<LeaseDto>({ state: "closed", reason: undefined })]);

      expect(status.tone).toBe("closed");
    });

    it("reports the provider close over a tenant close when several placements are closed", () => {
      const status = getDeploymentStatus("active", [
        mock<LeaseDto>({ state: "closed", reason: "lease_closed_owner" }),
        mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_unstable" })
      ]);

      expect(status.label).toBe("Closed by provider (workloads unstable)");
    });

    it("reports a provider close over an owner close that the chain recorded as unspecified", () => {
      const status = getDeploymentStatus("active", [
        mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_unspecified", group: mock<DeploymentGroup>({ state: "closed" }) }),
        mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_unspecified", group: mock<DeploymentGroup>({ state: "paused" }) })
      ]);

      expect(status.label).toBe("Closed by provider");
    });

    it("warns while a lease is being reclaimed", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "reclaiming" })]);

      expect(status.tone).toBe("warning");
    });

    it("reports a running tone while a lease is live", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "active" })]);

      expect(status.tone).toBe("running");
    });

    it.each([
      { workload: "loading", label: "Loading", tone: "loading" },
      { workload: "unreachable", label: "Provider not responding", tone: "warning" },
      { workload: "running", label: "Running", tone: "running" }
    ] as const)("reports '$label' for a live lease whose workload is $workload", ({ workload, label, tone }) => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "active" })], false, workload);

      expect(status).toEqual({ label, summaryLabel: label, tone });
    });

    it("reports a live lease whose services are still starting as spinning up", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "active" })], false, "starting");

      expect(status).toEqual({ label: "Spinning up", summaryLabel: "Spinning up", tone: "loading", isSpinningUp: true });
    });

    it("reports a lease being reclaimed over what its workload is doing", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "reclaiming" })], false, "starting");

      expect(status.label).toBe("Reclaiming");
    });

    it("reports a close running in the background over what the workload is doing", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "active" })], true, "starting");

      expect(status.label).toBe("Closing");
    });

    it("reports an update applied in the background over services still starting", () => {
      const status = getDeploymentStatus("active", [mock<LeaseDto>({ state: "active" })], false, "starting", true);

      expect(status).toEqual({ label: "Updating", summaryLabel: "Updating", tone: "loading" });
    });

    it("ignores the workload of a deployment that is closed", () => {
      const status = getDeploymentStatus("closed", [], false, "starting");

      expect(status).toEqual({ label: "Closed", summaryLabel: "Closed", tone: "closed" });
    });

    describe("when Console closed the deployment", () => {
      it("reads a close the chain records as the owner's as Console's, and says why", () => {
        const status = getDeploymentStatus("closed", [closedLease("lease_closed_owner")], false, undefined, false, "runtime_limit_reached");

        expect(status).toEqual({ label: "Closed by Console", summaryLabel: "Closed by Console", tone: "closed", reason: "It reached its runtime limit." });
      });

      it("reads an owner close the chain recorded as unspecified as Console's", () => {
        const lease = mock<LeaseDto>({ state: "closed", reason: "lease_closed_reason_unspecified", group: mock<DeploymentGroup>({ state: "closed" }) });

        const status = getDeploymentStatus("closed", [lease], false, undefined, false, "runtime_limit_reached");

        expect(status.label).toBe("Closed by Console");
      });

      it("warns about Console's close of a lease while the deployment is still open", () => {
        const status = getDeploymentStatus("active", [closedLease("lease_closed_owner")], false, undefined, false, "trial_ended");

        expect(status).toEqual({
          label: "Closed by Console",
          summaryLabel: "Closed by Console",
          tone: "warning",
          reason: "It reached the time limit for trial deployments."
        });
      });

      it.each([{ leases: [] }, { leases: null }])("reads a closed deployment that never got a lease as Console's (leases: $leases)", ({ leases }) => {
        const status = getDeploymentStatus("closed", leases, false, undefined, false, "no_lease");

        expect(status).toEqual({
          label: "Closed by Console",
          summaryLabel: "Closed by Console",
          tone: "closed",
          reason: "It never got a lease, so its deposit was returned."
        });
      });

      it.each([
        { reason: "lease_closed_reason_unstable", label: "Closed by provider (workloads unstable)" },
        { reason: "lease_closed_reason_insufficient_funds", label: "Closed (insufficient funds)" }
      ])("keeps saying '$label' for a lease its provider or the network closed", ({ reason, label }) => {
        const status = getDeploymentStatus("closed", [closedLease(reason)], false, undefined, false, "provider_unreachable");

        expect(status).toEqual({ label, summaryLabel: expect.any(String), tone: "closed" });
      });

      it("keeps reading a deployment that is still open with no lease by its state", () => {
        const status = getDeploymentStatus("active", [], false, undefined, false, "no_lease");

        expect(status.label).toBe("Running");
      });

      it("keeps reading a closed deployment whose lease list still shows a live lease as plainly closed", () => {
        const status = getDeploymentStatus("closed", [mock<LeaseDto>({ state: "active" })], false, undefined, false, "runtime_limit_reached");

        expect(status).toEqual({ label: "Closed", summaryLabel: "Closed", tone: "closed" });
      });
    });

    it.each([null, undefined])("reads an owner close as the owner's when Console gave no reason (%s)", consoleCloseReason => {
      const status = getDeploymentStatus("closed", [closedLease("lease_closed_owner")], false, undefined, false, consoleCloseReason);

      expect(status).toEqual({ label: "Closed by you", summaryLabel: "Closed by you", tone: "closed" });
    });

    function closedLease(reason: string) {
      return mock<LeaseDto>({ state: "closed", reason, group: mock<DeploymentGroup>({ state: "closed" }) });
    }
  });

  function setup(input: {
    state: string;
    leases?: LeaseDto[];
    isSummarized?: boolean;
    isClosing?: boolean;
    isUpdating?: boolean;
    workload?: WorkloadStatus;
    consoleCloseReason?: ConsoleCloseReason;
  }) {
    const CustomTooltip = vi.fn<typeof DEPENDENCIES.CustomTooltip>(({ title, children }) => (
      <>
        {title}
        {children}
      </>
    ));

    render(
      <DeploymentStatusBadge
        status={getDeploymentStatus(input.state, input.leases, input.isClosing, input.workload, input.isUpdating, input.consoleCloseReason)}
        leases={input.leases}
        isSummarized={input.isSummarized}
        dependencies={{ ...DEPENDENCIES, CustomTooltip }}
      />
    );

    return { ...input, CustomTooltip };
  }
});
