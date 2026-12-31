import type { FC } from "react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DeploymentDto } from "@src/types/deployment";
import { DEPENDENCIES, DeploymentNotificationsSection } from "./DeploymentNotificationsSection";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

describe("DeploymentNotificationsSection", () => {
  it("renders the alerts form when notifications are enabled", () => {
    setup({ isEnabled: true });

    expect(screen.getByText("alerts")).toBeInTheDocument();
  });

  it("shows a sign-in note when notifications are disabled", () => {
    setup({ isEnabled: false });

    expect(screen.getByText(/sign in to configure notifications/i)).toBeInTheDocument();
    expect(screen.queryByText("alerts")).not.toBeInTheDocument();
  });

  it("says low-balance alerts don't apply above the alerts of a reserved deployment", () => {
    setup({ isEnabled: true, isReserved: true });

    expect(screen.getByText("Low-balance alerts don't apply to reserved deployments.")).toBeInTheDocument();
    expect(screen.getByText("alerts")).toBeInTheDocument();
  });

  it("says nothing about low-balance alerts for a deployment off any reservation", () => {
    setup({ isEnabled: true });

    expect(screen.queryByText(/Low-balance alerts/)).not.toBeInTheDocument();
  });

  it("keeps the alerts form mounted, with what it holds, when the deployment turns out to be reserved", () => {
    const { rerender, mounts } = setup({ isEnabled: true, isReserved: false });

    rerender(true);

    expect(screen.getByText("Low-balance alerts don't apply to reserved deployments.")).toBeInTheDocument();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  function setup(input: { isEnabled: boolean; isReserved?: boolean }) {
    const mounts = vi.fn();
    const DeploymentAlerts: FC = () => {
      useEffect(() => mounts(), []);
      return <div>alerts</div>;
    };
    const deployment = mock<DeploymentDto>({ dseq: "1786440078202", state: "active" });
    const dependencies = MockComponents(DEPENDENCIES, { DeploymentAlerts });

    const view = render(
      <DeploymentNotificationsSection deployment={deployment} isEnabled={input.isEnabled} isReserved={input.isReserved} dependencies={dependencies} />
    );
    const rerender = (isReserved: boolean) =>
      view.rerender(<DeploymentNotificationsSection deployment={deployment} isEnabled={input.isEnabled} isReserved={isReserved} dependencies={dependencies} />);
    return { rerender, mounts };
  }
});
