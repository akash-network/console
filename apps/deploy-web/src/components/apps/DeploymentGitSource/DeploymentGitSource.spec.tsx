import { describe, expect, it, vi } from "bun:test";

import type { App } from "../appBuild/appBuild";
import type { DEPENDENCIES } from "./DeploymentGitSource";
import { DeploymentGitSource } from "./DeploymentGitSource";

import { render, screen } from "@testing-library/react";
import { buildApp, buildAppBuild } from "@tests/seeders/app";

describe(DeploymentGitSource.name, () => {
  it("looks up the App of the deployment by its dseq", () => {
    const { useDeploymentApp } = setup({ dseq: "1234567" });

    expect(useDeploymentApp).toHaveBeenCalledWith("1234567");
  });

  it("renders nothing for a deployment that is not built from a Git repository", () => {
    const { container } = setup({ app: undefined });

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the repository and the commit title of the latest build", () => {
    setup({
      app: buildApp({ repository: "acme/web", latestBuild: buildAppBuild({ commitMessage: "Add pricing page\n\nWith a table per plan" }) })
    });

    expect(screen.getByText("acme/web")).toBeInTheDocument();
    expect(screen.getByText("Add pricing page")).toBeInTheDocument();
    expect(screen.getByLabelText("Git repository")).toBeInTheDocument();
  });

  it("shows only the repository of an App that has never been built", () => {
    const { container } = setup({ app: buildApp({ repository: "acme/web", latestBuild: null }) });

    expect(container).toHaveTextContent(/^acme\/web$/);
  });

  function setup(input: { dseq?: string; app?: App }) {
    const useDeploymentApp = vi.fn<typeof DEPENDENCIES.useDeploymentApp>(() => input.app);

    const view = render(<DeploymentGitSource dseq={input.dseq ?? "1234567"} dependencies={{ useDeploymentApp }} />);

    return { ...view, useDeploymentApp };
  }
});
