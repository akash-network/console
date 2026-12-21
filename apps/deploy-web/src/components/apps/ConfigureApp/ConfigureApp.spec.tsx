import { describe, expect, it, vi } from "bun:test";

import type { RepositoryPreview } from "../appBuild/appBuild";
import { ConfigureApp } from "./ConfigureApp";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildRepositoryPreview } from "@tests/seeders/app";

const PORT_HINT = "Console passes the port to your app as PORT and publishes it over HTTP.";
const VARIABLES_HINT = "One NAME=value per line. They're available during the build and at runtime.";
const ROOT_DIRECTORY_HINT = "The folder your app lives in, such as apps/web in a monorepo. Leave empty for the repository root.";

describe(ConfigureApp.name, () => {
  it("shows the repository and what Console detected in it", () => {
    setup({ preview: buildRepositoryPreview({ repository: "acme/web", isPrivate: true, preset: { id: "next", label: "Next.js" } }) });

    expect(screen.getByText("acme/web")).toBeInTheDocument();
    expect(screen.getByLabelText("Private")).toBeInTheDocument();
    expect(screen.getByText("Detected:")).toHaveTextContent("Detected: Next.js");
  });

  it("does not mark a public repository as private", () => {
    setup({ preview: buildRepositoryPreview({ isPrivate: false }) });

    expect(screen.queryByLabelText("Private")).not.toBeInTheDocument();
  });

  it("starts from the defaults Console worked out", () => {
    setup({ preview: buildRepositoryPreview({ suggestedName: "web", defaultBranch: "main", branches: ["develop", "main"] }) });

    expect(screen.getByRole("textbox", { name: "App name" })).toHaveValue("web");
    expect(screen.getByRole("combobox", { name: "Production branch" })).toHaveTextContent("main");
    expect(screen.getByRole("combobox", { name: "Size" })).toHaveTextContent("Small (0.5 CPU, 512 MB memory)");
    expect(screen.getByRole("textbox", { name: "Port" })).toHaveValue("8080");
    expect(screen.getByRole("textbox", { name: "Port" })).not.toHaveClass("ring-destructive");
    expect(screen.getByText(/^Console passes the port/)).toHaveTextContent(PORT_HINT);
    expect(screen.getByRole("textbox", { name: "Environment variables" })).toHaveAttribute("placeholder", "API_URL=https://api.example.com\nLOG_LEVEL=info");
    expect(screen.getByText(VARIABLES_HINT)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Root directory" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Root directory" })).toHaveAttribute("placeholder", "./");
    expect(screen.getByRole("textbox", { name: "Root directory" })).not.toHaveClass("ring-destructive");
    expect(screen.getByText(ROOT_DIRECTORY_HINT)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("asks to detect the framework again when the root directory changes", async () => {
    const { user, onRootDirectoryChange, onDeploy } = setup({ preview: buildRepositoryPreview() });

    await user.type(screen.getByRole("textbox", { name: "Root directory" }), " apps/web ");
    expect(onRootDirectoryChange).not.toHaveBeenCalled();
    await user.tab();

    expect(onRootDirectoryChange).toHaveBeenCalledExactlyOnceWith("apps/web");
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it("does not detect again when the root directory is left as it was detected", async () => {
    const { user, onRootDirectoryChange } = setup({ preview: buildRepositoryPreview(), detectedRootDirectory: "apps/web" });

    expect(screen.getByRole("textbox", { name: "Root directory" })).toHaveValue("apps/web");
    expect(screen.getByRole("textbox", { name: "Root directory" })).toBeValid();
    expect(screen.getByRole("textbox", { name: "Root directory" })).toHaveAccessibleDescription(ROOT_DIRECTORY_HINT);
    await user.click(screen.getByRole("textbox", { name: "Root directory" }));
    await user.type(screen.getByRole("textbox", { name: "Root directory" }), "  ");
    await user.tab();

    expect(onRootDirectoryChange).not.toHaveBeenCalled();
  });

  it("tries the same root directory again after it could not be read", async () => {
    const { user, onRootDirectoryChange } = setup({ preview: buildRepositoryPreview(), detectedRootDirectory: "apps/web", detectionError: "offline" });

    await user.click(screen.getByRole("textbox", { name: "Root directory" }));
    await user.tab();

    expect(onRootDirectoryChange).toHaveBeenCalledExactlyOnceWith("apps/web");
  });

  it("supersedes a pending detection when the root directory goes back to the one detected", async () => {
    const { user, onRootDirectoryChange } = setup({ preview: buildRepositoryPreview(), detectedRootDirectory: "", isDetecting: true });

    await user.click(screen.getByRole("textbox", { name: "Root directory" }));
    await user.tab();

    expect(onRootDirectoryChange).toHaveBeenCalledExactlyOnceWith("");
  });

  it("shows that it is detecting the framework again", () => {
    setup({ preview: buildRepositoryPreview({ preset: { id: "next", label: "Next.js" } }), isDetecting: true });

    expect(screen.getByText("Detected:")).toHaveTextContent("Detected: Detecting…");
  });

  it("shows why the root directory could not be read in place of its hint", () => {
    setup({ preview: buildRepositoryPreview(), detectionError: "Directory apps/web was not found on branch main" });

    const input = screen.getByRole("textbox", { name: "Root directory" });
    expect(screen.getByRole("alert")).toHaveTextContent("Directory apps/web was not found on branch main");
    expect(input).toHaveClass("ring-destructive");
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription("Directory apps/web was not found on branch main");
    expect(screen.queryByText(ROOT_DIRECTORY_HINT)).not.toBeInTheDocument();
  });

  it("deploys with the defaults in one click, keeping the page in place", async () => {
    const { user, onDeploy } = setup({ preview: buildRepositoryPreview({ suggestedName: "web", defaultBranch: "main" }) });
    const submission = nextSubmission();

    await user.click(screen.getByRole("button", { name: "Deploy" }));

    expect(onDeploy).toHaveBeenCalledWith({ name: "web", branch: "main", rootDirectory: "", port: 8080, cpu: 0.5, memory: "512Mi", storage: "1Gi", env: {} });
    expect((await submission).defaultPrevented).toBe(true);
  });

  it("deploys with the name, branch, size, port and variables chosen", async () => {
    const { user, onDeploy } = setup({ preview: buildRepositoryPreview({ suggestedName: "web", defaultBranch: "main", branches: ["main", "release"] }) });

    await user.clear(screen.getByRole("textbox", { name: "App name" }));
    await user.type(screen.getByRole("textbox", { name: "App name" }), "  storefront  ");
    await user.click(screen.getByRole("combobox", { name: "Production branch" }));
    await user.click(screen.getByRole("option", { name: "release" }));
    await user.click(screen.getByRole("combobox", { name: "Size" }));
    await user.click(screen.getByRole("option", { name: "Large (2 CPU, 4 GB memory)" }));
    await user.type(screen.getByRole("textbox", { name: "Root directory" }), "  apps/shop ");
    await user.clear(screen.getByRole("textbox", { name: "Port" }));
    await user.type(screen.getByRole("textbox", { name: "Port" }), "3000");
    await user.type(screen.getByRole("textbox", { name: "Environment variables" }), 'API_URL=https://api.example.com{Enter}export LOG_LEVEL="info"');
    await user.click(screen.getByRole("button", { name: "Deploy" }));

    expect(onDeploy).toHaveBeenCalledWith({
      name: "storefront",
      branch: "release",
      rootDirectory: "apps/shop",
      port: 3000,
      cpu: 2,
      memory: "4Gi",
      storage: "4Gi",
      env: { API_URL: "https://api.example.com", LOG_LEVEL: "info" }
    });
  });

  it("deploys with the medium size when it is chosen", async () => {
    const { user, onDeploy } = setup({ preview: buildRepositoryPreview() });

    await user.click(screen.getByRole("combobox", { name: "Size" }));
    await user.click(screen.getByRole("option", { name: "Medium (1 CPU, 1 GB memory)" }));
    await user.click(screen.getByRole("button", { name: "Deploy" }));

    expect(onDeploy).toHaveBeenCalledWith(expect.objectContaining({ cpu: 1, memory: "1Gi", storage: "2Gi" }));
  });

  it("blocks deploying with a port outside 1 to 65535", async () => {
    const { user } = setup({ preview: buildRepositoryPreview() });

    await user.clear(screen.getByRole("textbox", { name: "Port" }));
    await user.type(screen.getByRole("textbox", { name: "Port" }), "70000");

    expect(screen.getByRole("alert")).toHaveTextContent("Enter a port between 1 and 65535.");
    expect(screen.getByRole("textbox", { name: "Port" })).toHaveClass("ring-destructive");
    expect(screen.queryByText(/^Console passes the port/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
  });

  it("blocks deploying while a variable line cannot be read, naming the first one", async () => {
    const { user } = setup({ preview: buildRepositoryPreview() });

    await user.type(screen.getByRole("textbox", { name: "Environment variables" }), "API_URL=https://api.example.com{Enter}not a variable{Enter}neither");

    expect(screen.getByRole("alert")).toHaveTextContent("Write each variable as NAME=value. Couldn't read: not a variable");
    expect(screen.queryByText(VARIABLES_HINT)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
  });

  it("blocks deploying without a name", async () => {
    const { user } = setup({ preview: buildRepositoryPreview({ suggestedName: "web" }) });

    await user.clear(screen.getByRole("textbox", { name: "App name" }));
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();

    await user.type(screen.getByRole("textbox", { name: "App name" }), "   ");
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
  });

  it("shows the error it is given", () => {
    setup({ preview: buildRepositoryPreview(), error: "Your organization has reached its App limit." });

    expect(screen.getByRole("alert")).toHaveTextContent("Your organization has reached its App limit.");
  });

  it("goes back to choosing a repository", async () => {
    const { user, onBack, onDeploy } = setup({ preview: buildRepositoryPreview() });

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(onBack).toHaveBeenCalledOnce();
    expect(onDeploy).not.toHaveBeenCalled();
  });

  it("shows progress and disables both buttons while deploying", () => {
    setup({ preview: buildRepositoryPreview(), isDeploying: true });

    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Deploy/ })).toBeDisabled();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  function nextSubmission() {
    return new Promise<Event>(resolve => document.addEventListener("submit", resolve, { once: true }));
  }

  it("shows what Console expects to go wrong above the Deploy button, which stays enabled", () => {
    const readiness: RepositoryPreview["readiness"] = [{ code: "no_buildpack", severity: "error", message: "The build will fail." }];
    setup({ preview: buildRepositoryPreview({ readiness }) });

    const findings = screen.getByRole("region", { name: "Before you deploy" });
    expect(findings).toHaveTextContent("The build will fail.");
    expect(findings.compareDocumentPosition(screen.getByRole("button", { name: "Deploy" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeEnabled();
  });

  it("says which branch the findings come from once another production branch is picked", async () => {
    const readiness: RepositoryPreview["readiness"] = [{ code: "node_no_start", severity: "warning", message: "No start script." }];
    const { user } = setup({ preview: buildRepositoryPreview({ readiness, defaultBranch: "main", branches: ["main", "release"] }) });
    const note = "Console checked the main branch, not the one you picked.";

    expect(screen.queryByText(note)).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox", { name: "Production branch" }));
    await user.click(screen.getByRole("option", { name: "release" }));

    expect(screen.getByRole("region", { name: "Before you deploy" })).toHaveTextContent(note);
  });

  it.each([
    { reason: "while the root directory is detected again", isDetecting: true, detectionError: undefined },
    { reason: "once the root directory could not be read", isDetecting: false, detectionError: "offline" }
  ])("hides findings of the previous root directory $reason", ({ isDetecting, detectionError }) => {
    const readiness: RepositoryPreview["readiness"] = [{ code: "node_no_start", severity: "warning", message: "No start script." }];
    setup({ preview: buildRepositoryPreview({ readiness }), isDetecting, detectionError });

    expect(screen.queryByRole("region", { name: "Before you deploy" })).not.toBeInTheDocument();
  });

  it("hides findings once the root directory is edited, before it is detected again", async () => {
    const readiness: RepositoryPreview["readiness"] = [{ code: "node_no_start", severity: "warning", message: "No start script." }];
    const { user } = setup({ preview: buildRepositoryPreview({ readiness }) });

    await user.type(screen.getByRole("textbox", { name: "Root directory" }), "apps/web");

    expect(screen.queryByRole("region", { name: "Before you deploy" })).not.toBeInTheDocument();
  });

  function setup(input: {
    preview: RepositoryPreview;
    detectedRootDirectory?: string;
    isDetecting?: boolean;
    detectionError?: string;
    isDeploying?: boolean;
    error?: string;
  }) {
    const onDeploy = vi.fn();
    const onBack = vi.fn();
    const onRootDirectoryChange = vi.fn();

    render(
      <ConfigureApp
        preview={input.preview}
        detectedRootDirectory={input.detectedRootDirectory ?? ""}
        isDetecting={input.isDetecting ?? false}
        detectionError={input.detectionError}
        isDeploying={input.isDeploying ?? false}
        error={input.error}
        onRootDirectoryChange={onRootDirectoryChange}
        onDeploy={onDeploy}
        onBack={onBack}
      />
    );

    return { user: userEvent.setup(), onDeploy, onBack, onRootDirectoryChange };
  }
});
