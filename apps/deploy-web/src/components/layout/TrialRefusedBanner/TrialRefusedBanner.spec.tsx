import { describe, expect, it } from "bun:test";

import { type DEPENDENCIES, TrialRefusedBanner } from "./TrialRefusedBanner";

import { render, screen } from "@testing-library/react";

describe(TrialRefusedBanner.name, () => {
  it("tells the user the trial could not start and links to support", () => {
    setup({ isTrialUnavailable: false });

    expect(screen.getByRole("status")).toHaveTextContent("Unable to start trial. Please contact support for assistance.");
    expect(screen.getByRole("link", { name: "contact support" })).toHaveAttribute("href", "mailto:support@akash.network");
    expect(screen.getByRole("status")).toHaveClass("bg-warning");
    expect(screen.queryByText("TrialUnavailableNotice")).not.toBeInTheDocument();
  });

  it("shows the trial unavailable notice instead to an account whose trial is unavailable", () => {
    setup({ isTrialUnavailable: true });

    expect(screen.getByRole("status")).toHaveTextContent("TrialUnavailableNotice");
    expect(screen.getByRole("status")).toHaveClass("bg-warning");
    expect(screen.queryByText(/Unable to start trial/)).not.toBeInTheDocument();
  });

  function setup(input: { isTrialUnavailable: boolean }) {
    const useIsTrialUnavailable: typeof DEPENDENCIES.useIsTrialUnavailable = () => input.isTrialUnavailable;
    const TrialUnavailableNotice: typeof DEPENDENCIES.TrialUnavailableNotice = () => <>TrialUnavailableNotice</>;

    render(<TrialRefusedBanner dependencies={{ useIsTrialUnavailable, TrialUnavailableNotice }} />);
  }
});
