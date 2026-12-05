import React from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import { DEPENDENCIES, TrialStatusPanel } from "./TrialStatusPanel";
import type { TrialStatus } from "./useTrialStatus";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe("TrialStatusPanel", () => {
  it("renders nothing when the wallet is no longer trialing", () => {
    setup({ trial: { isTrialing: false } });

    expect(screen.queryByRole("region", { name: "Free trial" })).not.toBeInTheDocument();
  });

  it("renders the panel under the Free trial section", () => {
    setup();

    expect(screen.getByRole("region", { name: "Free trial" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Time left" })).toBeInTheDocument();
  });

  it("shows the days remaining out of the full trial length", () => {
    setup({ trial: { daysLeft: 18, totalDays: 30 } });

    expect(screen.getByText("18 days")).toBeInTheDocument();
    expect(screen.getByText("18 days left out of 30 days before the trial ends")).toBeInTheDocument();
  });

  it("keeps the countdown singular on the last day", () => {
    setup({ trial: { daysLeft: 1, totalDays: 30 } });

    expect(screen.getByText("1 day")).toBeInTheDocument();
    expect(screen.getByText("1 day left out of 30 days before the trial ends")).toBeInTheDocument();
  });

  it("drains the progress bar as the trial runs down", () => {
    setup({ trial: { daysRemainingPercent: 60 } });

    expect(screen.getByRole("progressbar", { name: "Trial days remaining" })).toHaveAttribute("aria-valuenow", "60");
  });

  it("lists the trial limitations with the configured deployment duration", () => {
    setup({ trial: { deploymentDurationHours: 24 } });

    expect(screen.getByText("Deployments close automatically after 24 hours")).toBeInTheDocument();
    expect(screen.getByText("High-end GPUs are locked, though lower-end GPUs stay available")).toBeInTheDocument();
    expect(screen.getByText("GPU interconnect and GPU-backed confidential compute are unavailable")).toBeInTheDocument();
  });

  it("lists every GPU as locked while GPUs are turned off for the trial", () => {
    setup({ dependencies: { useFlag: flag => flag === "trial_gpu_disabled" } });

    expect(screen.getByText("GPUs are locked. Purchase credits to deploy on any GPU")).toBeInTheDocument();
    expect(screen.queryByText("High-end GPUs are locked, though lower-end GPUs stay available")).not.toBeInTheDocument();
    expect(screen.queryByText("GPU interconnect and GPU-backed confidential compute are unavailable")).not.toBeInTheDocument();
  });

  it("announces the trial has ended once no days remain", () => {
    setup({ trial: { daysLeft: 0, isExpired: true, daysRemainingPercent: 0 } });

    expect(screen.getByText("Ended")).toBeInTheDocument();
    expect(screen.getByText("Your free trial has ended")).toBeInTheDocument();
    expect(screen.queryByText(/days left/)).not.toBeInTheDocument();
  });

  it("holds the countdown and the bar back until the expiry is known", () => {
    setup({ trial: { daysLeft: null } });

    expect(screen.queryByText(/before the trial ends/)).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("holds the countdown back until the trial length is known", () => {
    setup({ trial: { totalDays: null } });

    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("explains what a first purchase unlocks and earns", () => {
    setup();

    expect(
      screen.getByText(/^Purchase credits to lift every limit above\. Your first purchase earns \d+% in bonus credits, up to \$\d+ free\.$/)
    ).toBeInTheDocument();
  });

  it("opens the app-wide add credits sheet on the purchase tab from the purchase button", async () => {
    const { openAddCredits } = setup();

    await userEvent.click(screen.getByRole("button", { name: "Purchase credits" }));

    expect(openAddCredits).toHaveBeenCalledWith({
      initialTab: "purchase",
      description: "Purchase credits to unlock GPUs, unlimited runtime, and the full Console.",
      context: "billing_trial_panel"
    });
  });

  function setup(input: { trial?: Partial<TrialStatus>; dependencies?: Partial<typeof DEPENDENCIES> } = {}) {
    const useTrialStatus = () =>
      mock<TrialStatus>({
        isTrialing: true,
        totalDays: 30,
        daysLeft: 18,
        daysRemainingPercent: 60,
        isExpired: false,
        deploymentDurationHours: 24,
        ...input.trial
      });
    const openAddCredits = vi.fn();
    const useAddCredits: typeof DEPENDENCIES.useAddCredits = () => openAddCredits;

    render(
      <TrialStatusPanel
        dependencies={{
          ...MockComponents(DEPENDENCIES, input.dependencies),
          Card: DEPENDENCIES.Card,
          Button: DEPENDENCIES.Button,
          Progress: DEPENDENCIES.Progress,
          useTrialStatus,
          useAddCredits,
          ...input.dependencies
        }}
      />
    );

    return { openAddCredits };
  }
});
