import { describe, expect, it } from "bun:test";

import type { RepositoryPreview } from "../appBuild/appBuild";
import { ReadinessFindings } from "./ReadinessFindings";

import { render, screen, within } from "@testing-library/react";

type Finding = RepositoryPreview["readiness"][number];

const NO_START: Finding = { code: "node_no_start", severity: "warning", message: "package.json has no start script, so the App won't start." };
const NO_BUILDPACK: Finding = { code: "no_buildpack", severity: "error", message: "Console found no Node.js code here, so the build will fail." };
const SUBMODULES: Finding = { code: "submodules", severity: "info", message: "Builds also fetch this repository's public submodules." };
const DEPLOY_ANYWAY = "Console only looked at a few files, so you can still deploy.";

describe(ReadinessFindings.name, () => {
  it("renders nothing when Console expects no problem", () => {
    const { container } = setup({ findings: [] });

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the API answered without findings", () => {
    const { container } = setup({ findings: undefined });

    expect(container).toBeEmptyDOMElement();
  });

  it("lists errors first, then warnings, then notes, each named for what it means", () => {
    setup({ findings: [SUBMODULES, NO_START, NO_BUILDPACK] });

    const items = within(screen.getByRole("region", { name: "Before you deploy" })).getAllByRole("listitem");
    expect(items.map(item => item.textContent)).toEqual([NO_BUILDPACK.message, NO_START.message, SUBMODULES.message]);
    expect(items.map(item => within(item).getByRole("img").getAttribute("aria-label"))).toEqual(["Build will fail", "Warning", "Note"]);
    expect(items.map(item => item.dataset.severity)).toEqual(["error", "warning", "info"]);
  });

  it("marks an error apart from a warning", () => {
    setup({ findings: [NO_START, NO_BUILDPACK] });

    expect(screen.getByText(NO_BUILDPACK.message).closest("li")).toHaveClass("text-destructive", "border-destructive/50");
    expect(screen.getByText(NO_START.message).closest("li")).not.toHaveClass("text-destructive");
    expect(screen.getByText(NO_START.message).closest("li")).toHaveClass("border-warning/50");
  });

  it("says the user can still deploy when the build is expected to fail", () => {
    setup({ findings: [NO_BUILDPACK] });

    expect(screen.getByText(DEPLOY_ANYWAY)).toBeInTheDocument();
  });

  it("says the user can still deploy when an error comes with warnings", () => {
    setup({ findings: [NO_START, NO_BUILDPACK] });

    expect(screen.getByText(DEPLOY_ANYWAY)).toBeInTheDocument();
  });

  it("does not mention deploying anyway for warnings alone", () => {
    setup({ findings: [NO_START, SUBMODULES] });

    expect(screen.queryByText(DEPLOY_ANYWAY)).not.toBeInTheDocument();
  });

  it("names the branch the findings were read from", () => {
    setup({ findings: [NO_START], checkedBranch: "main" });

    expect(screen.getByRole("region", { name: "Before you deploy" })).toHaveTextContent("Console checked the main branch, not the one you picked.");
  });

  it("names no branch when the findings describe the one picked", () => {
    setup({ findings: [NO_START] });

    expect(screen.queryByText(/Console checked/)).not.toBeInTheDocument();
  });

  function setup(input: { findings: Finding[] | undefined; checkedBranch?: string }) {
    return render(<ReadinessFindings findings={input.findings} checkedBranch={input.checkedBranch} />);
  }
});
