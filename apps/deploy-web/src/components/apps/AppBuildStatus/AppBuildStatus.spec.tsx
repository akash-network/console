import { describe, expect, it } from "bun:test";

import type { AppBuildStatus as Status } from "../appBuild/appBuild";
import { AppBuildStatus } from "./AppBuildStatus";

import { render, screen } from "@testing-library/react";

describe(AppBuildStatus.name, () => {
  it.each([
    { status: "queued", label: "Queued" },
    { status: "building", label: "Building" },
    { status: "deploying", label: "Deploying" }
  ] as const)("shows a spinner next to the $label label of a $status build", ({ status, label }) => {
    setup({ status });

    expect(screen.getByText(label)).toHaveAttribute("data-status", status);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it.each([
    { status: "ready", label: "Ready", dotClass: "bg-green-500" },
    { status: "failed", label: "Failed", dotClass: "bg-red-500" },
    { status: "cancelled", label: "Cancelled", dotClass: "bg-muted-foreground/50" }
  ] as const)("shows a $dotClass dot instead of a spinner next to the $label label of a $status build", ({ status, label, dotClass }) => {
    setup({ status });

    const badge = screen.getByText(label);
    expect(badge).toHaveAttribute("data-status", status);
    expect(badge.firstElementChild).toHaveClass("h-2", "w-2", "rounded-full", dotClass);
    expect(badge.firstElementChild).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the badge on one line and adds the class it is given", () => {
    setup({ status: "ready", className: "ml-auto" });

    expect(screen.getByText("Ready")).toHaveClass("inline-flex", "whitespace-nowrap", "ml-auto");
  });

  function setup(input: { status: Status; className?: string }) {
    return render(<AppBuildStatus status={input.status} className={input.className} />);
  }
});
