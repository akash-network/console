import { mock } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "bun:test";

import { recallImportProject, rememberImportProject } from "@src/components/apps/importProject/importProject";
import type { DEPENDENCIES } from "./RepositorySource";
import { RepositorySource } from "./RepositorySource";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

type Connection = NonNullable<ReturnType<typeof DEPENDENCIES.useGithubInstallationsQuery>["data"]>;
type Repository = NonNullable<ReturnType<typeof DEPENDENCIES.useGithubRepositoriesQuery>["data"]>[number];

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize?client_id=console&state=abc";
const NOT_CONFIGURED = "GitHub is not connected to this Console environment yet, so only public repositories can be imported, by their address.";
const CONNECT_EXPLANATION =
  "Connect a GitHub account and pick the repositories Console may read. Console gets read-only access to those repositories and nothing else.";
const NO_MATCH = "No repository matches. Console only sees the repositories chosen on GitHub for this account.";

describe(RepositorySource.name, () => {
  it("shows that the GitHub accounts are loading", () => {
    setup({ isLoadingConnection: true });

    expect(screen.getByText("Loading your GitHub accounts…")).toBeInTheDocument();
    expect(screen.queryByText(NOT_CONFIGURED)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "GitHub account" })).not.toBeInTheDocument();
  });

  it("explains that importing needs write access to a project when the API refuses the GitHub accounts for that reason", () => {
    setup({
      connectionError: new ApiError(
        403,
        { code: "app_import_forbidden", message: "Importing a repository needs write access" },
        "GET /v1/github/installations → 403"
      )
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Importing a repository needs write access to a project in this organization. Ask an owner or admin for access."
    );
    expect(screen.queryByRole("button", { name: /Connect GitHub/ })).not.toBeInTheDocument();
  });

  it("says when the GitHub accounts could not be loaded", () => {
    setup({ connectionError: new ApiError(500, { message: "Internal Server Error" }, "GET /v1/github/installations → 500") });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load your GitHub accounts. Try again in a moment.");
  });

  it("explains that only public repositories can be imported where GitHub is not set up", () => {
    setup({ connection: { isConfigured: false, installations: [] } });

    expect(screen.getByText(NOT_CONFIGURED)).toBeInTheDocument();
    expect(screen.queryByText("Loading your GitHub accounts…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add GitHub account" })).not.toBeInTheDocument();
  });

  it("sends the user to GitHub to connect a first account", async () => {
    const { user, createAuthorizeUrl, redirectTo } = setup({ connection: { isConfigured: true, installations: [] } });

    expect(screen.getByText(CONNECT_EXPLANATION)).toBeInTheDocument();
    expect(screen.queryByText(NOT_CONFIGURED)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add GitHub account" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));

    expect(createAuthorizeUrl).toHaveBeenCalledWith(undefined);
    expect(redirectTo).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it("remembers the project the import started in before leaving for GitHub", async () => {
    const { user, redirectTo } = setup({ connection: { isConfigured: true, installations: [] }, projectId: "project-1" });
    redirectTo.mockImplementation(() => expect(recallImportProject()).toBe("project-1"));

    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));

    expect(redirectTo).toHaveBeenCalledTimes(1);
    expect(recallImportProject()).toBe("project-1");
  });

  it("forgets an earlier project when leaving for GitHub from an import outside any project", async () => {
    rememberImportProject("project-of-an-earlier-import");
    const { user, redirectTo } = setup({ connection: { isConfigured: true, installations: [] } });

    await user.click(screen.getByRole("button", { name: "Connect GitHub" }));

    expect(redirectTo).toHaveBeenCalledTimes(1);
    expect(recallImportProject()).toBeUndefined();
  });

  it("disables Connect GitHub while the GitHub address is being prepared", () => {
    setup({ connection: { isConfigured: true, installations: [] }, authorizeUrlStatus: "pending" });

    expect(screen.getByRole("button", { name: /Connect GitHub/ })).toBeDisabled();
  });

  it("says when connecting GitHub could not start", () => {
    setup({ connection: { isConfigured: true, installations: [] }, authorizeUrlStatus: "error" });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't start connecting GitHub. Try again in a moment.");
  });

  it("lists the repositories of the first connected account", () => {
    const { useGithubRepositoriesQuery } = setup({
      connection: CONNECTED,
      repositories: { "inst-1": [repository({ name: "acme/web", isPrivate: true }), repository({ name: "acme/api", isPrivate: false })] }
    });

    const rows = screen.getAllByRole("listitem");
    expect(screen.getByRole("combobox", { name: "GitHub account" })).toHaveTextContent("acme");
    expect(useGithubRepositoriesQuery).toHaveBeenLastCalledWith("inst-1");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("acme/web");
    expect(within(rows[0]).getByLabelText("Private")).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent("acme/api");
    expect(within(rows[1]).getByLabelText("Public")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import acme/web" })).toBeEnabled();
    expect(screen.queryByText(NO_MATCH)).not.toBeInTheDocument();
    expect(screen.queryByText(CONNECT_EXPLANATION)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_CONFIGURED)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading repositories…")).not.toBeInTheDocument();
  });

  it("imports a repository with the account that shares it", async () => {
    const { user, onChoose } = setup({ connection: CONNECTED, repositories: { "inst-1": [repository({ name: "acme/web" })] } });

    await user.click(screen.getByRole("button", { name: "Import acme/web" }));

    expect(onChoose).toHaveBeenCalledWith({ repository: "acme/web", githubInstallationId: "inst-1" });
  });

  it("sends the user to GitHub to add another account", async () => {
    const { user, createAuthorizeUrl, redirectTo } = setup({ connection: CONNECTED, repositories: { "inst-1": [] } });

    await user.click(screen.getByRole("button", { name: "Add GitHub account" }));

    expect(createAuthorizeUrl).toHaveBeenCalledWith(undefined);
    expect(redirectTo).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it("filters the repositories by name, ignoring case and surrounding spaces", async () => {
    const { user } = setup({
      connection: CONNECTED,
      repositories: { "inst-1": [repository({ name: "acme/Web-App" }), repository({ name: "acme/api" })] }
    });

    await user.type(screen.getByRole("textbox", { name: "Search repositories" }), "  WEB  ");

    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Import acme/Web-App" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Import acme/api" })).not.toBeInTheDocument();
  });

  it("says when no repository matches the search", async () => {
    const { user } = setup({ connection: CONNECTED, repositories: { "inst-1": [repository({ name: "acme/web" })] } });

    await user.type(screen.getByRole("textbox", { name: "Search repositories" }), "billing");

    expect(screen.getByText(NO_MATCH)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("lists and imports the repositories of the account switched to", async () => {
    const { user, onChoose, useGithubRepositoriesQuery } = setup({
      connection: CONNECTED,
      repositories: { "inst-1": [repository({ name: "acme/web" })], "inst-2": [repository({ name: "globex/site" })] }
    });

    await user.click(screen.getByRole("combobox", { name: "GitHub account" }));
    await user.click(screen.getByRole("option", { name: "globex" }));
    await user.click(screen.getByRole("button", { name: "Import globex/site" }));

    expect(useGithubRepositoriesQuery).toHaveBeenLastCalledWith("inst-2");
    expect(screen.queryByRole("button", { name: "Import acme/web" })).not.toBeInTheDocument();
    expect(onChoose).toHaveBeenCalledWith({ repository: "globex/site", githubInstallationId: "inst-2" });
  });

  it("shows that the repositories are loading", () => {
    setup({ connection: CONNECTED, repositoriesStatus: "pending" });

    expect(screen.getByText("Loading repositories…")).toBeInTheDocument();
    expect(screen.queryByText(NO_MATCH)).not.toBeInTheDocument();
  });

  it("says when the repositories could not be loaded", () => {
    setup({ connection: CONNECTED, repositoriesStatus: "error" });

    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load the repositories of this account.");
    expect(screen.queryByText(NO_MATCH)).not.toBeInTheDocument();
  });

  it("shows progress on the repository being read and disables every other way in", async () => {
    const { user } = setup({
      connection: CONNECTED,
      repositories: { "inst-1": [repository({ name: "acme/web" }), repository({ name: "acme/api" })] },
      readingRepository: "acme/web"
    });

    await user.type(screen.getByRole("textbox", { name: "Repository address" }), "acme/site");

    const [readingRow, otherRow] = screen.getAllByRole("listitem");
    expect(within(readingRow).getByRole("status")).toBeInTheDocument();
    expect(within(otherRow).queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import acme/web" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import acme/api" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("continues with a public repository by its address, without surrounding spaces, keeping the page in place", async () => {
    const { user, onChoose } = setup({ connection: { isConfigured: false, installations: [] } });
    const submission = nextSubmission();

    await user.type(screen.getByRole("textbox", { name: "Repository address" }), "  https://github.com/acme/site  ");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(onChoose).toHaveBeenCalledWith({ repository: "https://github.com/acme/site" });
    expect((await submission).defaultPrevented).toBe(true);
  });

  it("does not continue without a public repository address", async () => {
    const { user, onChoose } = setup({ connection: { isConfigured: false, installations: [] } });

    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Repository address" }), "   {Enter}");

    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("shows the error it is given", () => {
    setup({ connection: { isConfigured: false, installations: [] }, error: "This repository does not exist." });

    expect(screen.getByRole("alert")).toHaveTextContent("This repository does not exist.");
  });

  function nextSubmission() {
    return new Promise<Event>(resolve => document.addEventListener("submit", resolve, { once: true }));
  }

  function repository(overrides: Partial<Repository>): Repository {
    return { name: "acme/web", isPrivate: false, defaultBranch: "main", ...overrides };
  }

  function setup(input: {
    connection?: Connection;
    connectionError?: ApiError;
    isLoadingConnection?: boolean;
    repositories?: Record<string, Repository[]>;
    repositoriesStatus?: keyof typeof REPOSITORIES_STATUSES;
    authorizeUrlStatus?: "pending" | "error";
    readingRepository?: string;
    error?: string;
    projectId?: string;
  }) {
    window.sessionStorage.clear();
    const onChoose = vi.fn();
    const redirectTo = vi.fn();
    const createAuthorizeUrl = vi
      .fn<ReturnType<typeof DEPENDENCIES.useCreateGithubAuthorizeUrlMutation>["mutateAsync"]>()
      .mockResolvedValue({ data: { url: AUTHORIZE_URL } });
    const useGithubRepositoriesQuery = vi.fn<typeof DEPENDENCIES.useGithubRepositoriesQuery>(installationId =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useGithubRepositoriesQuery>>({ ...REPOSITORIES_STATUSES[input.repositoriesStatus ?? "success"] }), {
        data: input.repositories?.[installationId ?? ""]
      })
    );
    const dependencies: typeof DEPENDENCIES = {
      useGithubInstallationsQuery: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useGithubInstallationsQuery>>({ isLoading: input.isLoadingConnection ?? false }), {
          data: input.connection,
          isError: !!input.connectionError,
          error: input.connectionError ?? null
        }),
      useGithubRepositoriesQuery,
      useCreateGithubAuthorizeUrlMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useCreateGithubAuthorizeUrlMutation>>(
          input.authorizeUrlStatus === "error"
            ? { mutateAsync: createAuthorizeUrl, isPending: false, isError: true }
            : { mutateAsync: createAuthorizeUrl, isPending: input.authorizeUrlStatus === "pending", isError: false }
        )
    };

    render(
      <RepositorySource
        readingRepository={input.readingRepository}
        error={input.error}
        projectId={input.projectId}
        onChoose={onChoose}
        redirectTo={redirectTo}
        dependencies={dependencies}
      />
    );

    return { user: userEvent.setup(), onChoose, redirectTo, createAuthorizeUrl, useGithubRepositoriesQuery };
  }
});

const REPOSITORIES_STATUSES = {
  pending: { isLoading: true, isError: false, isSuccess: false },
  error: { isLoading: false, isError: true, isSuccess: false },
  success: { isLoading: false, isError: false, isSuccess: true }
} as const;

const CONNECTED: Connection = {
  isConfigured: true,
  installations: [
    { id: "inst-1", accountLogin: "acme", accountType: "Organization" },
    { id: "inst-2", accountLogin: "globex", accountType: "User" }
  ]
};
