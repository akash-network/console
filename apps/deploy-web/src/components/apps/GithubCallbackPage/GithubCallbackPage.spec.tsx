import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { rememberImportProject } from "@src/components/apps/importProject/importProject";
import { DEPENDENCIES, GithubCallbackPage } from "./GithubCallbackPage";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

const GITHUB_PARAMS = { installationId: "4242", code: "github-code", state: "signed-state" };

describe(GithubCallbackPage.name, () => {
  it("hands what GitHub sent to the API while it shows that it is connecting", () => {
    const { connect, Layout } = setup(GITHUB_PARAMS);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith({ data: GITHUB_PARAMS }, { onSuccess: expect.any(Function) });
    expect(Layout.mock.lastCall?.[0]).toMatchObject({ background: "dots" });
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("Connecting your GitHub account…")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("returns to the import page once GitHub is connected", () => {
    const { connect, replace } = setup(GITHUB_PARAMS);

    connect.mock.lastCall?.[1]?.onSuccess?.(mock(), mock(), undefined);

    expect(replace).toHaveBeenCalledWith("/apps/new");
  });

  it("returns to the import page of the project the import started in", () => {
    const { connect, replace } = setup({ ...GITHUB_PARAMS, importProjectId: "project-1" });

    connect.mock.lastCall?.[1]?.onSuccess?.(mock(), mock(), undefined);

    expect(replace).toHaveBeenCalledWith("/apps/new?projectId=project-1");
  });

  it("leads back to the import page of the project the import started in when GitHub was not connected", () => {
    setup({ code: "github-code", importProjectId: "project-1" });

    expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new?projectId=project-1");
  });

  it("connects only once however often the page renders", () => {
    const { connect, rerender } = setup(GITHUB_PARAMS);

    rerender(GITHUB_PARAMS);
    rerender(GITHUB_PARAMS);

    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("connects once what GitHub sent reaches the page after it first rendered", () => {
    const { connect, rerender } = setup({});

    rerender(GITHUB_PARAMS);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith({ data: GITHUB_PARAMS }, { onSuccess: expect.any(Function) });
  });

  it.each([
    { missing: "installation id", params: { code: "github-code", state: "signed-state" } },
    { missing: "code", params: { installationId: "4242", state: "signed-state" } },
    { missing: "state", params: { installationId: "4242", code: "github-code" } }
  ])("explains that GitHub did not send enough to connect when the $missing is missing", ({ params }) => {
    const { connect } = setup(params);

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("GitHub did not send what Console needs to finish connecting.");
    expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new");
    expect(screen.queryByText("Connecting your GitHub account…")).not.toBeInTheDocument();
  });

  it("shows why the API refused to connect GitHub", () => {
    setup({ ...GITHUB_PARAMS, error: new ApiError(400, { message: "This GitHub installation belongs to another account." }, "POST → 400") });

    expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This GitHub installation belongs to another account.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("asks to start again when connecting fails for a reason the API did not explain", () => {
    setup({ ...GITHUB_PARAMS, error: new Error("Network Error") });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't connect this GitHub account. Start connecting again from the import page.");
    expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new");
  });

  it("styles the way back as a small outline button", () => {
    setup({ code: "github-code" });

    expect(screen.getByRole("link", { name: "Back to import" })).toHaveClass("border", "border-input", "h-8");
  });

  function setup(input: { installationId?: string; code?: string; state?: string; error?: Error; importProjectId?: string }) {
    rememberImportProject(input.importProjectId);
    const replace = vi.fn();
    const connect = vi.fn<ReturnType<typeof DEPENDENCIES.useConnectGithubInstallationMutation>["mutate"]>();
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const dependencies = MockComponents(DEPENDENCIES, {
      Layout,
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ replace }),
      useConnectGithubInstallationMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useConnectGithubInstallationMutation>>(), {
          mutate: connect,
          isError: !!input.error,
          error: input.error ?? null
        })
    });
    const page = (params: { installationId?: string; code?: string; state?: string }) => (
      <GithubCallbackPage installationId={params.installationId} code={params.code} state={params.state} dependencies={dependencies} />
    );
    const view = render(page(input));

    return { connect, replace, Layout, rerender: (params: { installationId?: string; code?: string; state?: string }) => view.rerender(page(params)) };
  }
});
