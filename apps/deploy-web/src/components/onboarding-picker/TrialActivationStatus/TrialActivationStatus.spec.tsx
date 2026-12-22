import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { TrialActivationStatus } from "./TrialActivationStatus";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(TrialActivationStatus.name, () => {
  it("says the trial is being activated and lets the user pick what to deploy meanwhile", () => {
    setup({});

    expect(screen.getByRole("status")).toHaveTextContent("Activating your free trial");
    expect(screen.getByRole("status")).toHaveTextContent(
      "This usually takes under 30 seconds. You can already pick what to deploy. It starts on its own as soon as your trial is ready."
    );
    expect(screen.queryByRole("link", { name: "Contact support" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows the hint it is given instead", () => {
    setup({ hint: "Your free first deployment is offered here as soon as it's ready." });

    expect(screen.getByRole("status")).toHaveTextContent("Your free first deployment is offered here as soon as it's ready.");
    expect(screen.getByRole("status")).not.toHaveTextContent("pick what to deploy");
  });

  it("says a picked deployment starts on its own and offers to choose something else", async () => {
    const onCancelQueuedDeploy = vi.fn();
    setup({ hasQueuedDeploy: true, onCancelQueuedDeploy });

    expect(screen.getByRole("status")).toHaveTextContent("Your deployment starts on its own as soon as your trial is ready.");
    await userEvent.click(screen.getByRole("button", { name: "Choose something else" }));

    expect(onCancelQueuedDeploy).toHaveBeenCalledTimes(1);
  });

  it("says a slow activation is still being tried and offers support", () => {
    setup({ isSlow: true });

    expect(screen.getByRole("status")).toHaveTextContent("This is taking longer than usual, and we're still trying.");
    expect(screen.getByRole("link", { name: "Contact support" })).toHaveAttribute("href", "mailto:support@akash.network");
  });

  function setup(input: Partial<ComponentProps<typeof TrialActivationStatus>>) {
    render(<TrialActivationStatus isSlow={false} {...input} />);
  }
});
