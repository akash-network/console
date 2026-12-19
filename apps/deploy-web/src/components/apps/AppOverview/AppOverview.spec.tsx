import type { ReactElement } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "bun:test";

import type { App, AppBuild } from "../appBuild/appBuild";
import type { DEPENDENCIES } from "./AppOverview";
import { AppOverview } from "./AppOverview";

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildApp, buildAppBuild } from "@tests/seeders/app";

const PRODUCTION_BUILD = buildAppBuild({
  id: "build-3",
  status: "ready",
  isProduction: true,
  hasImage: true,
  trigger: "push",
  commitSha: "abcdef1234567890",
  commitMessage: "Add pricing page\n\nWith a table per plan",
  commitAuthor: "Ann Lee",
  startedAt: "2025-03-03T10:00:00.000Z",
  finishedAt: "2025-03-03T10:01:30.000Z",
  createdAt: "2025-03-03T10:00:00.000Z"
});
const PREVIOUS_BUILD = buildAppBuild({
  id: "build-2",
  status: "ready",
  isProduction: false,
  hasImage: true,
  trigger: "manual",
  commitSha: "1234567fedcba",
  commitMessage: "Add search",
  commitAuthor: null,
  startedAt: "2025-03-02T10:00:00.000Z",
  finishedAt: "2025-03-02T10:00:45.000Z",
  createdAt: "2025-03-02T10:00:00.000Z"
});
const FAILED_BUILD = buildAppBuild({
  id: "build-1",
  status: "failed",
  isProduction: false,
  hasImage: false,
  trigger: "import",
  createdAt: "2025-03-01T10:00:00.000Z"
});
const UNFINISHED_BUILD = buildAppBuild({
  id: "build-4",
  status: "building",
  isProduction: false,
  hasImage: false,
  trigger: "rollback",
  commitAuthor: null,
  startedAt: "2025-03-04T10:00:00.000Z",
  finishedAt: null,
  createdAt: "2025-03-04T10:00:00.000Z"
});

describe(AppOverview.name, () => {
  it("reads the builds of the App", () => {
    const { useAppBuildsQuery } = setup({});

    expect(useAppBuildsQuery).toHaveBeenCalledWith("app-1");
  });

  it("shows the production address, status, commit and branch", () => {
    setup({});

    const production = screen.getByRole("region", { name: "Production" });
    const address = within(production).getByRole("link", { name: "web.example.com" });
    expect(address).toHaveAttribute("href", "https://web.example.com");
    expect(address).toHaveAttribute("target", "_blank");
    expect(within(production).getByText("Ready")).toHaveAttribute("data-status", "ready");
    expect(within(production).getByText("Add pricing page")).toBeInTheDocument();
    expect(within(production).getByText("abcdef1")).toBeInTheDocument();
    expect(within(production).getByText("release")).toBeInTheDocument();
  });

  it("shows the root directory production is built from under its branch", () => {
    setup({ app: buildOverviewApp({ rootDirectory: "apps/web" }) });

    const production = screen.getByRole("region", { name: "Production" });
    expect(within(production).getByText("apps/web")).toBeInTheDocument();
  });

  it("names no root directory for an App built from the repository root", () => {
    setup({ app: buildOverviewApp({ rootDirectory: null }) });

    const production = screen.getByRole("region", { name: "Production" });
    expect(within(production).getByText("release").closest("dd")).toHaveTextContent(/^release$/);
  });

  it("leaves out the link to the deployment production runs as", () => {
    setup({});

    expect(screen.queryByRole("link", { name: /^Deployment/ })).not.toBeInTheDocument();
  });

  it("shows a plain HTTP production address without its scheme", () => {
    setup({ app: buildOverviewApp({ productionUrl: "http://web.example.com" }) });

    expect(within(screen.getByRole("region", { name: "Production" })).getByRole("link", { name: "web.example.com" })).toHaveAttribute(
      "href",
      "http://web.example.com"
    );
  });

  it("only drops a scheme that starts the production address", () => {
    setup({ app: buildOverviewApp({ productionUrl: "web.example.com/?next=https://example.com" }) });

    expect(
      within(screen.getByRole("region", { name: "Production" })).getByRole("link", { name: "web.example.com/?next=https://example.com" })
    ).toBeInTheDocument();
  });

  it("says the production address is not available when there is none", () => {
    setup({ app: buildOverviewApp({ productionUrl: null }) });

    const production = screen.getByRole("region", { name: "Production" });
    expect(within(production).getByText("Not available")).toBeInTheDocument();
    expect(within(production).queryByRole("link")).not.toBeInTheDocument();
  });

  it("says the first deployment is on its way while the first build is unfinished", () => {
    setup({ app: buildOverviewApp({ latestBuild: UNFINISHED_BUILD }), builds: [UNFINISHED_BUILD] });

    const production = screen.getByRole("region", { name: "Production" });
    expect(within(production).getByText("The first deployment is on its way.")).toBeInTheDocument();
    expect(screen.queryByText("Nothing is running yet. Redeploy to try again.")).not.toBeInTheDocument();
    expect(within(production).queryByRole("term")).not.toBeInTheDocument();
  });

  it("says nothing is running once the first build has ended without reaching production", () => {
    setup({ app: buildOverviewApp({ latestBuild: FAILED_BUILD }), builds: [FAILED_BUILD] });

    expect(within(screen.getByRole("region", { name: "Production" })).getByText("Nothing is running yet. Redeploy to try again.")).toBeInTheDocument();
    expect(screen.queryByText("The first deployment is on its way.")).not.toBeInTheDocument();
  });

  it("says nothing is running while the builds have not loaded", () => {
    setup({ app: buildOverviewApp({ latestBuild: null }), builds: undefined });

    expect(screen.getByText("Nothing is running yet. Redeploy to try again.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Builds" })).queryByRole("listitem")).not.toBeInTheDocument();
  });

  it("lists every build with its commit, trigger, author and duration, marking the current one", () => {
    setup({ builds: [UNFINISHED_BUILD, PRODUCTION_BUILD, PREVIOUS_BUILD, FAILED_BUILD] });

    const [unfinishedRow, productionRow, previousRow, failedRow] = within(screen.getByRole("region", { name: "Builds" })).getAllByRole("listitem");
    expect(screen.getByRole("heading", { level: 2, name: "Builds" })).toBeInTheDocument();
    expect(within(productionRow).getByRole("link", { name: "Add pricing page" })).toHaveAttribute("href", "/apps/app-1/deployments/build-3");
    expect(within(productionRow).getByText("Ready")).toHaveAttribute("data-status", "ready");
    expect(productionRow).toHaveTextContent("abcdef1Pushby Ann LeeCurrent1m 30sMar 3, 2025");
    expect(within(previousRow).getByRole("link", { name: "Add search" })).toHaveAttribute("href", "/apps/app-1/deployments/build-2");
    expect(previousRow).toHaveTextContent("1234567Redeploy45sMar 2, 2025");
    expect(within(previousRow).queryByText("Current")).not.toBeInTheDocument();
    expect(within(failedRow).getByText("Failed")).toHaveAttribute("data-status", "failed");
    expect(failedRow).toHaveTextContent("First deploy");
    expect(unfinishedRow).toHaveTextContent("RollbackMar 4, 2025");
  });

  it("offers to roll back only to an earlier ready build that kept its image", () => {
    setup({ builds: [UNFINISHED_BUILD, PRODUCTION_BUILD, PREVIOUS_BUILD, FAILED_BUILD] });

    const [unfinishedRow, productionRow, previousRow, failedRow] = within(screen.getByRole("region", { name: "Builds" })).getAllByRole("listitem");
    expect(within(previousRow).getByRole("button", { name: "Roll back" })).toBeEnabled();
    expect(within(productionRow).queryByRole("button", { name: "Roll back" })).not.toBeInTheDocument();
    expect(within(failedRow).queryByRole("button", { name: "Roll back" })).not.toBeInTheDocument();
    expect(within(unfinishedRow).queryByRole("button", { name: "Roll back" })).not.toBeInTheDocument();
  });

  it("puts Redeploy in the Builds section", () => {
    setup({});

    expect(within(screen.getByRole("region", { name: "Builds" })).getByRole("button", { name: "Redeploy" })).toBeEnabled();
  });

  it("redeploys the latest commit and opens the new build", async () => {
    const { user, redeploy, push } = setup({});
    redeploy.mockResolvedValue({ data: buildAppBuild({ id: "build-9" }) });

    await user.click(screen.getByRole("button", { name: "Redeploy" }));

    expect(redeploy).toHaveBeenCalledWith({ id: "app-1" });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/apps/app-1/deployments/build-9"));
  });

  it("reports a redeploy that could not start with the reason the API gives", async () => {
    const { user, redeploy, push, enqueueSnackbar } = setup({});
    redeploy.mockRejectedValue(new ApiError(402, { message: "Add funds to deploy." }, "POST /v1/apps/app-1/builds"));

    await user.click(screen.getByRole("button", { name: "Redeploy" }));

    await waitFor(() =>
      expect(lastSnackbar(enqueueSnackbar)).toEqual({
        props: { title: "Couldn't start the deployment", subTitle: "Add funds to deploy.", iconVariant: "error" },
        options: { variant: "error" }
      })
    );
    expect(push).not.toHaveBeenCalled();
  });

  it("reports a redeploy that could not start without a reason when the API gives none", async () => {
    const { user, redeploy, enqueueSnackbar } = setup({});
    redeploy.mockRejectedValue(new Error("offline"));

    await user.click(screen.getByRole("button", { name: "Redeploy" }));

    await waitFor(() =>
      expect(lastSnackbar(enqueueSnackbar).props).toStrictEqual({ title: "Couldn't start the deployment", subTitle: undefined, iconVariant: "error" })
    );
  });

  it("disables Redeploy while a redeploy starts", () => {
    setup({ isRedeploying: true });

    expect(screen.getByRole("button", { name: /Redeploy/ })).toBeDisabled();
  });

  it("explains that GitHub access was removed and disables Redeploy", () => {
    setup({ app: buildOverviewApp({ repositoryAccess: "disconnected" }) });

    const notice = screen.getByRole("alert");
    expect(within(notice).getByText("GitHub access was removed")).toBeInTheDocument();
    expect(
      within(notice).getByText(
        "Console can no longer read this repository, so this App stopped deploying. What is running keeps running. Connect the GitHub account again to resume."
      )
    ).toBeInTheDocument();
    expect(notice).toHaveClass("text-destructive");
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeDisabled();
  });

  it("explains that an App imported by address does not deploy on push", () => {
    setup({ app: buildOverviewApp({ repositoryAccess: "public" }) });

    const notice = screen.getByRole("alert");
    expect(within(notice).getByText("This App does not deploy on push")).toBeInTheDocument();
    expect(
      within(notice).getByText(
        "It was imported by address, without a connected GitHub account, so Console is not told about new commits. Use Redeploy to build the latest commit."
      )
    ).toBeInTheDocument();
    expect(notice).toHaveClass("text-foreground");
    expect(notice).not.toHaveClass("text-destructive");
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeEnabled();
  });

  it("shows no notice for an App that deploys on push", () => {
    setup({ app: buildOverviewApp({ repositoryAccess: "installation" }) });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeEnabled();
  });

  it("rolls production back to an earlier build once the user confirms", async () => {
    const { user, confirm, rollback, enqueueSnackbar } = setup({});
    rollback.mockResolvedValue({ data: buildAppBuild() });

    await user.click(screen.getByRole("button", { name: "Roll back" }));

    expect(confirm).toHaveBeenCalledWith({
      title: "Roll production back?",
      message: 'Production will run "Add search" (1234567) again. Nothing is rebuilt, and the address stays the same.'
    });
    await waitFor(() => expect(rollback).toHaveBeenCalledWith({ id: "app-1", buildId: "build-2" }));
    await waitFor(() =>
      expect(lastSnackbar(enqueueSnackbar)).toEqual({ props: { title: "Rolling production back", iconVariant: "info" }, options: { variant: "info" } })
    );
  });

  it("keeps production as it is when the user declines the rollback", async () => {
    const { user, confirm, rollback, enqueueSnackbar } = setup({ isConfirmed: false });

    await user.click(screen.getByRole("button", { name: "Roll back" }));

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(rollback).not.toHaveBeenCalled();
    expect(enqueueSnackbar).not.toHaveBeenCalled();
  });

  it("reports a rollback that failed", async () => {
    const { user, rollback, enqueueSnackbar } = setup({});
    rollback.mockRejectedValue(new ApiError(409, { message: "The image of this build is gone." }, "POST /v1/apps/app-1/builds/build-2/rollback"));

    await user.click(screen.getByRole("button", { name: "Roll back" }));

    await waitFor(() =>
      expect(lastSnackbar(enqueueSnackbar)).toEqual({
        props: { title: "Couldn't roll back", subTitle: "The image of this build is gone.", iconVariant: "error" },
        options: { variant: "error" }
      })
    );
    expect(enqueueSnackbar).toHaveBeenCalledOnce();
  });

  it("disables rolling back while a rollback is under way", () => {
    setup({ isRollingBack: true });

    expect(screen.getByRole("button", { name: "Roll back" })).toBeDisabled();
  });

  it("deletes the App once the user confirms and returns to the deployments", async () => {
    const { user, confirm, deleteApp, enqueueSnackbar, push } = setup({});
    deleteApp.mockResolvedValue(undefined);

    await user.click(screen.getByRole("button", { name: "Delete App" }));

    expect(confirm).toHaveBeenCalledWith({
      title: "Delete web?",
      message: "This closes the production deployment and stops any build in progress. The repository is not touched."
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/deployments"));
    expect(deleteApp).toHaveBeenCalledWith({ id: "app-1" });
    expect(lastSnackbar(enqueueSnackbar)).toEqual({ props: { title: "Deleted web", iconVariant: "success" }, options: { variant: "success" } });
  });

  it("keeps the App when the user declines deleting it", async () => {
    const { user, confirm, deleteApp, enqueueSnackbar, push } = setup({ isConfirmed: false });

    await user.click(screen.getByRole("button", { name: "Delete App" }));

    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(deleteApp).not.toHaveBeenCalled();
    expect(enqueueSnackbar).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("reports an App that could not be deleted and stays on it", async () => {
    const { user, deleteApp, enqueueSnackbar, push } = setup({});
    deleteApp.mockRejectedValue(new ApiError(500, { message: "Closing the deployment failed." }, "DELETE /v1/apps/app-1"));

    await user.click(screen.getByRole("button", { name: "Delete App" }));

    await waitFor(() =>
      expect(lastSnackbar(enqueueSnackbar)).toEqual({
        props: { title: "Couldn't delete the App", subTitle: "Closing the deployment failed.", iconVariant: "error" },
        options: { variant: "error" }
      })
    );
    expect(enqueueSnackbar).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
  });

  it("disables deleting while the App is being deleted", () => {
    setup({ isDeleting: true });

    expect(screen.getByRole("button", { name: /Delete App/ })).toBeDisabled();
  });

  function buildOverviewApp(overrides: Partial<App>) {
    return buildApp({
      id: "app-1",
      name: "web",
      repository: "acme/web",
      repositoryAccess: "installation",
      productionBranch: "release",
      productionUrl: "https://web.example.com",
      productionDeploymentId: "1234567",
      latestBuild: PRODUCTION_BUILD,
      ...overrides
    });
  }

  function lastSnackbar(enqueueSnackbar: ReturnType<typeof vi.fn>) {
    const [element, options] = enqueueSnackbar.mock.lastCall as [ReactElement<Record<string, unknown>>, Record<string, unknown>];
    return { props: element.props, options };
  }

  function setup(input: { app?: App; builds?: AppBuild[]; isConfirmed?: boolean; isRedeploying?: boolean; isRollingBack?: boolean; isDeleting?: boolean }) {
    const app = input.app ?? buildOverviewApp({});
    const builds = "builds" in input ? input.builds : [PRODUCTION_BUILD, PREVIOUS_BUILD];
    const push = vi.fn();
    const enqueueSnackbar = vi.fn();
    const confirm = vi.fn<ReturnType<typeof DEPENDENCIES.usePopup>["confirm"]>(async () => input.isConfirmed ?? true);
    const redeploy = vi.fn<ReturnType<typeof DEPENDENCIES.useRedeployAppMutation>["mutateAsync"]>();
    const rollback = vi.fn<ReturnType<typeof DEPENDENCIES.useRollbackAppMutation>["mutateAsync"]>();
    const deleteApp = vi.fn<ReturnType<typeof DEPENDENCIES.useDeleteAppMutation>["mutateAsync"]>();
    const useAppBuildsQuery = vi.fn<typeof DEPENDENCIES.useAppBuildsQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppBuildsQuery>>(), { data: builds })
    );
    const dependencies: typeof DEPENDENCIES = {
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push }),
      usePopup: () => mock<ReturnType<typeof DEPENDENCIES.usePopup>>({ confirm }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar }),
      useAppBuildsQuery,
      useRedeployAppMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useRedeployAppMutation>>({ mutateAsync: redeploy, isPending: input.isRedeploying ?? false }),
      useRollbackAppMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useRollbackAppMutation>>({ mutateAsync: rollback, isPending: input.isRollingBack ?? false }),
      useDeleteAppMutation: () => mock<ReturnType<typeof DEPENDENCIES.useDeleteAppMutation>>({ mutateAsync: deleteApp, isPending: input.isDeleting ?? false })
    };

    render(<AppOverview app={app} dependencies={dependencies} />);

    return { user: userEvent.setup(), push, enqueueSnackbar, confirm, redeploy, rollback, deleteApp, useAppBuildsQuery };
  }
});
