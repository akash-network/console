import { describe, expect, it, vi } from "bun:test";

import type { DeployCtaState } from "../../deployCtaState/deployCtaState";
import { WorkspaceCtaButton } from "../WorkspaceCtaButton/WorkspaceCtaButton";
import { ConfigureWorkspaceHeader } from "./ConfigureWorkspaceHeader";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";

describe(ConfigureWorkspaceHeader.name, () => {
  it("titles the page under the back control and summarizes the deployment's resources", () => {
    setup({ ctaState: "request-quotes" });

    expect(screen.getByText("back control")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Configure your deployment" })).toBeInTheDocument();
    expect(screen.getByText("In some instances, not all providers will submit a bid for your deployment.")).toBeInTheDocument();
    expect(screen.getByText("resource summary")).toBeInTheDocument();
  });

  it("offers no action while the deployment is configured, since providers are chosen from the availability panel", () => {
    setup({ ctaState: "request-quotes" });

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the bid phase action beside the resources", () => {
    setup({ ctaState: "select-providers" });

    expect(screen.getByRole("button", { name: "Select providers to deploy" })).toBeDisabled();
  });

  it.each<[DeployCtaState, string, "onDeploy" | "onRetry" | "onCloseAndEdit"]>([
    ["deploy", "Deploy", "onDeploy"],
    ["retry", "Retry", "onRetry"],
    ["close-and-edit", "Close and Edit", "onCloseAndEdit"]
  ])("runs the %s action", async (ctaState, name, handler) => {
    const handlers = setup({ ctaState });

    await userEvent.click(screen.getByRole("button", { name }));

    expect(handlers[handler]).toHaveBeenCalled();
  });

  it("holds the deploy back with the reason while something blocks it", async () => {
    const handlers = setup({ ctaState: "deploy", blockedReason: "1 required field is empty" });

    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));

    expect(screen.getByText("1 required field is empty")).toBeInTheDocument();
    expect(handlers.onBlockedAttempt).toHaveBeenCalled();
    expect(handlers.onDeploy).not.toHaveBeenCalled();
  });

  function setup(input: { ctaState: DeployCtaState; blockedReason?: string }) {
    const handlers = { onDeploy: vi.fn(), onRetry: vi.fn(), onCloseAndEdit: vi.fn(), onBlockedAttempt: vi.fn() };
    render(
      <ConfigureWorkspaceHeader
        backButton={<span>back control</span>}
        ctaState={input.ctaState}
        blockedReason={input.blockedReason}
        {...handlers}
        dependencies={{
          DeploymentResourceSummary: () => <span>resource summary</span>,
          WorkspaceCtaButton: props => <WorkspaceCtaButton {...props} dependencies={accountActionGatesFor("active")} />
        }}
      />
    );
    return handlers;
  }
});
