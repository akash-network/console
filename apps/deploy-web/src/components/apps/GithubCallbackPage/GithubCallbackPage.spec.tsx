import { mock } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "bun:test";

import { rememberImportProject } from "@src/components/apps/importProject/importProject";
import { DEPENDENCIES, GithubCallbackPage } from "./GithubCallbackPage";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

type ReachableInstallation = NonNullable<ReturnType<typeof DEPENDENCIES.useCreateGithubAuthorizationMutation>["data"]>["data"]["installations"][number];

const GITHUB_PARAMS = { installationId: "4242", code: "github-code", state: "signed-state" };
const AUTHORIZATION_PARAMS = { code: "github-code", state: "signed-state" };
const INSTALL_URL = "https://github.com/apps/akash-console/installations/new?state=signed-state";
const CONNECT_FAILURE = "Couldn't connect this GitHub account. Start connecting again from the import page.";
const ACME: ReachableInstallation = { accountLogin: "acme", accountType: "Organization", connectedId: null, choice: "acme-choice" };
const OCTOCAT: ReachableInstallation = { accountLogin: "octocat", accountType: "User", connectedId: null, choice: "octocat-choice" };
const GLOBEX: ReachableInstallation = {
  accountLogin: "globex",
  accountType: "Organization",
  connectedId: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b",
  choice: "globex-choice"
};

describe(GithubCallbackPage.name, () => {
  it("hands what GitHub sent to the API while it shows that it is connecting", () => {
    const { connect, authorize, Layout } = setup(GITHUB_PARAMS);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith({ data: GITHUB_PARAMS }, { onSuccess: expect.any(Function) });
    expect(authorize).not.toHaveBeenCalled();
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
    { missing: "code", params: { installationId: "4242", state: "signed-state" } },
    { missing: "state", params: { installationId: "4242", code: "github-code" } },
    { missing: "state of an authorization", params: { code: "github-code" } }
  ])("explains that GitHub did not send enough to connect when the $missing is missing", ({ params }) => {
    const { connect, authorize } = setup(params);

    expect(connect).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("GitHub did not send what Console needs to finish connecting.");
    expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new");
    expect(screen.queryByText("Connecting your GitHub account…")).not.toBeInTheDocument();
  });

  it("shows why the API refused to connect GitHub", () => {
    setup({ ...GITHUB_PARAMS, connectionError: new ApiError(400, { message: "This GitHub installation belongs to another account." }, "POST → 400") });

    expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This GitHub installation belongs to another account.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("asks to start again when connecting fails for a reason the API did not explain", () => {
    setup({ ...GITHUB_PARAMS, connectionError: new Error("Network Error") });

    expect(screen.getByRole("alert")).toHaveTextContent(CONNECT_FAILURE);
    expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new");
  });

  it("styles the way back as a small outline button", () => {
    setup({ code: "github-code" });

    expect(screen.getByRole("link", { name: "Back to import" })).toHaveClass("border", "border-input", "h-8");
  });

  describe("when GitHub sends a code without an installation", () => {
    it("asks the API which installations the user can reach while it shows that it is looking", () => {
      const { authorize, connect } = setup(AUTHORIZATION_PARAMS);

      expect(authorize).toHaveBeenCalledTimes(1);
      expect(authorize).toHaveBeenCalledWith({ data: AUTHORIZATION_PARAMS }, { onSuccess: expect.any(Function) });
      expect(connect).not.toHaveBeenCalled();
      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.getByText("Looking up your GitHub accounts…")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("asks only once however often the page renders", () => {
      const { authorize, rerender } = setup(AUTHORIZATION_PARAMS);

      rerender(AUTHORIZATION_PARAMS);

      expect(authorize).toHaveBeenCalledTimes(1);
    });

    it("sends the user to GitHub's install screen when the user reaches no installation", () => {
      const { authorize, createInstallUrl, redirectTo } = setup(AUTHORIZATION_PARAMS);

      authorize.mock.lastCall?.[1]?.onSuccess?.({ data: { installations: [] } }, mock(), undefined);
      createInstallUrl.mock.lastCall?.[1]?.onSuccess?.({ data: { url: INSTALL_URL } }, undefined, undefined);

      expect(createInstallUrl).toHaveBeenCalledWith(undefined, { onSuccess: expect.any(Function) });
      expect(redirectTo).toHaveBeenCalledWith(INSTALL_URL);
    });

    it("stays on the page when the user reaches some installation", () => {
      const { authorize, createInstallUrl } = setup(AUTHORIZATION_PARAMS);

      authorize.mock.lastCall?.[1]?.onSuccess?.({ data: { installations: [ACME] } }, mock(), undefined);

      expect(createInstallUrl).not.toHaveBeenCalled();
    });

    it("shows that it is opening GitHub when the user reaches no installation", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [] });

      expect(screen.getByText("Opening GitHub…")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("shows why GitHub's install screen could not be opened when the user reaches no installation", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [], installUrlError: new ApiError(503, { message: "GitHub is not connected" }, "POST → 503") });

      expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("GitHub is not connected");
      expect(screen.queryByText("Opening GitHub…")).not.toBeInTheDocument();
    });

    it("asks to start again when the install screen fails to open for a reason the API did not explain", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [], installUrlError: new Error("Network Error") });

      expect(screen.getByRole("alert")).toHaveTextContent(CONNECT_FAILURE);
    });

    it("shows why the API refused to list the installations", () => {
      setup({ ...AUTHORIZATION_PARAMS, authorizationError: new ApiError(400, { message: "GitHub did not accept this authorization." }, "POST → 400") });

      expect(screen.getByRole("heading", { name: "GitHub was not connected" })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("GitHub did not accept this authorization.");
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("asks to start again when listing the installations fails for a reason the API did not explain", () => {
      setup({ ...AUTHORIZATION_PARAMS, authorizationError: new Error("Network Error") });

      expect(screen.getByRole("alert")).toHaveTextContent(CONNECT_FAILURE);
    });

    it("lists the installations, offering to connect those the organization does not have yet", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [ACME, GLOBEX], importProjectId: "project-1" });

      const rows = screen.getAllByRole("listitem");
      expect(screen.getByRole("heading", { name: "Choose a GitHub account" })).toBeInTheDocument();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent("acme");
      expect(within(rows[0]).getByRole("button", { name: "Connect acme" })).toBeEnabled();
      expect(rows[1]).toHaveTextContent("globex");
      expect(within(rows[1]).getByText("Connected")).toBeInTheDocument();
      expect(within(rows[1]).queryByRole("button")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Install on another GitHub account" })).toBeEnabled();
      expect(screen.getByRole("link", { name: "Back to import" })).toHaveAttribute("href", "/apps/new?projectId=project-1");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("says that accounts where the user cannot see every repository are not listed", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [ACME] });

      expect(screen.getByText(/Accounts where you can't see every repository aren't listed\./)).toBeInTheDocument();
    });

    it("connects the chosen installation and returns to the import page", async () => {
      const { user, connect, replace } = setup({ ...AUTHORIZATION_PARAMS, installations: [ACME, OCTOCAT] });

      await user.click(screen.getByRole("button", { name: "Connect octocat" }));
      connect.mock.lastCall?.[1]?.onSuccess?.(mock(), mock(), undefined);

      expect(connect).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledWith({ data: { choice: "octocat-choice" } }, { onSuccess: expect.any(Function) });
      expect(replace).toHaveBeenCalledWith("/apps/new");
    });

    it("disables every row while the chosen installation connects", async () => {
      const { user } = setup({ ...AUTHORIZATION_PARAMS, installations: [ACME, OCTOCAT] });

      await user.click(screen.getByRole("button", { name: "Connect octocat" }));

      expect(screen.getByRole("button", { name: "Connect acme" })).toBeDisabled();
      expect(screen.getByRole("button", { name: /Connect octocat/ })).toBeDisabled();
      expect(within(screen.getByRole("button", { name: /Connect octocat/ })).getByRole("status")).toBeInTheDocument();
      expect(within(screen.getByRole("button", { name: "Connect acme" })).queryByRole("status")).not.toBeInTheDocument();
    });

    it("disables installing on another account while the chosen installation connects", async () => {
      const { user, createInstallUrl } = setup({ ...AUTHORIZATION_PARAMS, installations: [ACME, OCTOCAT] });

      await user.click(screen.getByRole("button", { name: "Connect octocat" }));
      await user.click(screen.getByRole("button", { name: "Install on another GitHub account" }));

      expect(screen.getByRole("button", { name: "Install on another GitHub account" })).toBeDisabled();
      expect(createInstallUrl).not.toHaveBeenCalled();
    });

    it("disables every row while GitHub's install screen is being prepared", async () => {
      const { user, connect } = setup({ ...AUTHORIZATION_PARAMS, installations: [ACME, OCTOCAT], isInstallUrlPending: true });

      await user.click(screen.getByRole("button", { name: "Connect acme" }));

      expect(screen.getByRole("button", { name: "Connect acme" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Connect octocat" })).toBeDisabled();
      expect(connect).not.toHaveBeenCalled();
    });

    it("keeps the list with the reason when the API refuses to connect the chosen installation", async () => {
      const { user } = setup({
        ...AUTHORIZATION_PARAMS,
        installations: [ACME, OCTOCAT],
        connectionError: new ApiError(400, { message: "This GitHub connection has expired." }, "POST → 400")
      });

      await user.click(screen.getByRole("button", { name: "Connect octocat" }));

      expect(screen.getByRole("alert")).toHaveTextContent("This GitHub connection has expired.");
      expect(screen.getByRole("button", { name: "Connect acme" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Connect octocat" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Install on another GitHub account" })).toBeEnabled();
    });

    it("sends the user to GitHub's install screen to install on another account", async () => {
      const { user, createInstallUrl, redirectTo } = setup({ ...AUTHORIZATION_PARAMS, installations: [GLOBEX] });

      await user.click(screen.getByRole("button", { name: "Install on another GitHub account" }));
      createInstallUrl.mock.lastCall?.[1]?.onSuccess?.({ data: { url: INSTALL_URL } }, undefined, undefined);

      expect(createInstallUrl).toHaveBeenCalledWith(undefined, { onSuccess: expect.any(Function) });
      expect(redirectTo).toHaveBeenCalledWith(INSTALL_URL);
    });

    it("disables installing on another account while GitHub's install screen is being prepared", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [GLOBEX], isInstallUrlPending: true });

      expect(screen.getByRole("button", { name: /Install on another GitHub account/ })).toBeDisabled();
    });

    it("keeps the list when GitHub's install screen could not be opened, asking to start again", () => {
      setup({ ...AUTHORIZATION_PARAMS, installations: [ACME], installUrlError: new Error("Network Error") });

      expect(screen.getByRole("alert")).toHaveTextContent(CONNECT_FAILURE);
      expect(screen.getByRole("button", { name: "Connect acme" })).toBeEnabled();
    });
  });

  function setup(input: {
    installationId?: string;
    code?: string;
    state?: string;
    importProjectId?: string;
    connectionError?: Error;
    installations?: ReachableInstallation[];
    authorizationError?: Error;
    installUrlError?: Error;
    isInstallUrlPending?: boolean;
  }) {
    rememberImportProject(input.importProjectId);
    const replace = vi.fn();
    const redirectTo = vi.fn();
    const connect = vi.fn<ReturnType<typeof DEPENDENCIES.useConnectGithubInstallationMutation>["mutate"]>();
    const authorize = vi.fn<ReturnType<typeof DEPENDENCIES.useCreateGithubAuthorizationMutation>["mutate"]>();
    const createInstallUrl = vi.fn<ReturnType<typeof DEPENDENCIES.useCreateGithubInstallUrlMutation>["mutate"]>();
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const dependencies = MockComponents(DEPENDENCIES, {
      Layout,
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ replace }),
      useConnectGithubInstallationMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useConnectGithubInstallationMutation>>(), {
          mutate: connect,
          isError: !!input.connectionError,
          error: input.connectionError ?? null
        }),
      useCreateGithubAuthorizationMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCreateGithubAuthorizationMutation>>(), {
          mutate: authorize,
          isError: !!input.authorizationError,
          error: input.authorizationError ?? null,
          data: input.installations && { data: { installations: input.installations } }
        }),
      useCreateGithubInstallUrlMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCreateGithubInstallUrlMutation>>(), {
          mutate: createInstallUrl,
          isPending: input.isInstallUrlPending ?? false,
          isError: !!input.installUrlError,
          error: input.installUrlError ?? null
        })
    });
    const page = (params: { installationId?: string; code?: string; state?: string }) => (
      <GithubCallbackPage installationId={params.installationId} code={params.code} state={params.state} redirectTo={redirectTo} dependencies={dependencies} />
    );
    const view = render(page(input));

    return {
      user: userEvent.setup(),
      connect,
      authorize,
      createInstallUrl,
      replace,
      redirectTo,
      Layout,
      rerender: (params: { installationId?: string; code?: string; state?: string }) => view.rerender(page(params))
    };
  }
});
