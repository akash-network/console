import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { App } from "@src/components/apps/appBuild/appBuild";
import type { ListedDeploymentDto } from "@src/types/deployment";
import type { AccountStatus } from "@src/types/user";
import type { DeploymentsCollectionProps } from "./DeploymentsCollection";
import type { DeploymentsEmptyStateProps } from "./DeploymentsEmptyState";
import type { DeploymentsListProject } from "./DeploymentsList";
import { DEPENDENCIES, DeploymentsList, MAX_SEARCH_LENGTH } from "./DeploymentsList";
import type { useDeploymentsListModel } from "./useDeploymentsListModel";

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildApp } from "@tests/seeders/app";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";
import { MockComponents } from "@tests/unit/mocks";

type Model = ReturnType<typeof useDeploymentsListModel>;

describe("DeploymentsList", () => {
  describe("when scoped to a project", () => {
    const project: DeploymentsListProject = { id: "project-1", name: "storefront", title: <h1>storefront switcher</h1>, aside: <p>project activity</p> };

    it("lists only the project's deployments under the project's title", () => {
      const { useDeploymentsListModel, NextSeo } = setup({}, { project });

      expect(useDeploymentsListModel).toHaveBeenCalledWith({ projectId: "project-1" });
      expect(screen.getByRole("heading", { name: "storefront switcher" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Deployments" })).not.toBeInTheDocument();
      expect(NextSeo.mock.lastCall?.[0]).toEqual({ title: "storefront" });
    });

    it("shows the project's side column next to its deployments", () => {
      setup({ hasPageResults: true }, { project });

      expect(screen.getByText("project activity")).toBeInTheDocument();
      expect(screen.getByText("collection")).toBeInTheDocument();
    });

    it("labels the deployments column with how many are active", () => {
      setup({ hasPageResults: true, activeTotal: 3 }, { project });

      const column = screen.getByRole("region", { name: "Deployments" });
      expect(within(column).getByText("Deployments")).toBeInTheDocument();
      expect(within(column).getByText("3 active")).toBeInTheDocument();
      expect(within(column).getByText("collection")).toBeInTheDocument();
      expect(within(column).queryByText("project activity")).not.toBeInTheDocument();
    });

    it("labels the deployments column above the empty state", () => {
      setup({ hasSettledWithoutActiveDeployments: true, activeTotal: 0 }, { project });

      const column = screen.getByRole("region", { name: "Deployments" });
      expect(within(column).getByText("0 active")).toBeInTheDocument();
      expect(within(column).getByText("empty state")).toBeInTheDocument();
    });

    it("leaves the reservation strip to project pages", () => {
      const { ProjectReservationStrip } = setup({ hasPageResults: true });

      expect(ProjectReservationStrip).not.toHaveBeenCalled();
      expect(screen.queryByText("reservation strip")).not.toBeInTheDocument();
    });

    it("labels the deployments column without a count while the count is unknown", () => {
      setup({ activeTotal: null }, { project });

      const column = screen.getByRole("region", { name: "Deployments" });
      expect(within(column).getByText("Deployments")).toBeInTheDocument();
      expect(within(column).queryByText(/active$/)).not.toBeInTheDocument();
    });

    it("starts new deployments in the project", () => {
      const { newDeploymentUrl, DeploymentsEmptyState } = setup({ hasSettledWithoutActiveDeployments: true }, { project });

      expect(newDeploymentUrl).toHaveBeenCalledWith({ projectId: "project-1" });
      expect(DeploymentsEmptyState.mock.lastCall?.[0]).toMatchObject({ projectId: "project-1" });
    });

    it("asks whether the caller may deploy into this project", () => {
      const { canManageDeployments } = setup({}, { project });

      expect(canManageDeployments).toHaveBeenCalledWith("project-1");
    });

    it("offers no new deployment in a project the caller only views", () => {
      setup({}, { project, access: { canManageDeployments: () => false } });

      expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
    });

    it("explains view-only access instead of a deploy prompt in an empty project the caller only views", () => {
      const { DeploymentsEmptyState } = setup({ hasSettledWithoutActiveDeployments: true }, { project, access: { canManageDeployments: () => false } });

      expect(screen.getByText("view only")).toBeInTheDocument();
      expect(DeploymentsEmptyState).not.toHaveBeenCalled();
    });

    it("keeps a suspended user from starting a new deployment", () => {
      setup({}, { project, accountStatus: "suspended" });

      expect(screen.getByRole("link", { name: /New deployment/ })).toHaveAttribute("aria-disabled", "true");
    });

    it("deploys into the project even when the caller may deploy nowhere else", () => {
      setup({}, { project, access: { canDeployAnywhere: false } });

      expect(screen.getByRole("link", { name: /New deployment/ })).toBeInTheDocument();
    });

    it("puts the team's reservation strip above the project's deployments, counting the page's deployments", () => {
      const pageDeployments = [mock<ListedDeploymentDto>({ dseq: "1" })];
      const { ProjectReservationStrip } = setup({ hasPageResults: true, pageDeployments }, { project });

      expect(within(screen.getByRole("region", { name: "Deployments" })).getByText("reservation strip")).toBeInTheDocument();
      expect(ProjectReservationStrip.mock.lastCall?.[0]).toEqual({ deployments: pageDeployments });
    });

    it("keeps the project's own side column rather than the recent activity", () => {
      const { RecentActivity } = setup({ hasPageResults: true }, { project });

      expect(within(screen.getByRole("complementary")).getByText("project activity")).toBeInTheDocument();
      expect(RecentActivity).not.toHaveBeenCalled();
    });

    it("lists the project's git deployments that have no deployment yet", () => {
      const { useUnplacedApps } = setup({}, { project });

      expect(useUnplacedApps).toHaveBeenCalledWith({ projectId: "project-1" });
    });
  });

  describe("when no project is in scope", () => {
    it("shows the recent activity in a side column beside the deployments", () => {
      setup({ hasPageResults: true });

      const sideColumn = screen.getByRole("complementary");
      expect(within(sideColumn).getByRole("region", { name: "Recent activity" })).toBeInTheDocument();
      expect(within(sideColumn).queryByText("collection")).not.toBeInTheDocument();
      expect(sideColumn.previousElementSibling).toContainElement(screen.getByText("collection"));
      expect(sideColumn.parentElement).toHaveClass("grid", "lg:grid-cols-[minmax(0,1fr)_320px]");
    });

    it("labels the deployments column as the caller's own with how many are active, level with the recent activity label", () => {
      setup({ hasPageResults: true, activeTotal: 3 });

      const column = screen.getByRole("region", { name: "My deployments" });
      expect(within(column).getByText("My deployments")).toBeInTheDocument();
      expect(within(column).getByText("3 active")).toBeInTheDocument();
      expect(within(column).getByText("collection")).toBeInTheDocument();
      expect(screen.getByRole("complementary").previousElementSibling).toBe(column);
    });

    it("labels the deployments column without a count while the count is unknown", () => {
      setup({ activeTotal: null });

      const column = screen.getByRole("region", { name: "My deployments" });
      expect(within(column).getByText("My deployments")).toBeInTheDocument();
      expect(within(column).queryByText(/active$/)).not.toBeInTheDocument();
    });

    it("offers no new deployment to a caller who may deploy into no project", () => {
      setup({}, { access: { canDeployAnywhere: false } });

      expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
    });

    it("explains view-only access instead of a deploy prompt to a caller who may deploy into no project", () => {
      const { DeploymentsEmptyState, ViewOnlyNotice } = setup({ hasSettledWithoutActiveDeployments: true }, { access: { canDeployAnywhere: false } });

      expect(ViewOnlyNotice).toHaveBeenCalled();
      expect(DeploymentsEmptyState).not.toHaveBeenCalled();
    });

    it("tells a caller who was given no project that they have none, instead of a deploy prompt", () => {
      const { ViewOnlyNotice } = setup({ hasSettledWithoutActiveDeployments: true }, { access: { canDeployAnywhere: false, hasNoProjects: true } });

      expect(ViewOnlyNotice.mock.lastCall?.[0]).toEqual({ reason: "no_projects" });
    });

    it("shows neither prompt while the caller's access is still being read", () => {
      const { DeploymentsEmptyState, ViewOnlyNotice } = setup(
        { hasSettledWithoutActiveDeployments: true },
        { access: { isLoading: true, canDeployAnywhere: false } }
      );

      expect(DeploymentsEmptyState).not.toHaveBeenCalled();
      expect(ViewOnlyNotice).not.toHaveBeenCalled();
    });

    it("offers to read the caller's access again instead of calling it view-only when it could not be read", async () => {
      const retry = vi.fn();
      const { DeploymentsEmptyState, ViewOnlyNotice } = setup(
        { hasSettledWithoutActiveDeployments: true },
        { access: { isError: true, retry, canDeployAnywhere: false } }
      );

      expect(screen.getByText("Couldn't check what you can do in these projects.")).toBeInTheDocument();
      expect(DeploymentsEmptyState).not.toHaveBeenCalled();
      expect(ViewOnlyNotice).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(retry).toHaveBeenCalledTimes(1);
    });
  });

  it("offers a member who only reads deployments neither a new deployment nor a selection to close", () => {
    const { DeploymentsCollection, DeploymentsEmptyState, ViewOnlyNotice } = setup(
      { hasPageResults: true, hasSettledWithoutActiveDeployments: true },
      { canChangeDeployments: false }
    );

    expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
    expect(DeploymentsCollection.mock.lastCall?.[0]).toMatchObject({ isSelectable: false });
    expect(DeploymentsEmptyState).not.toHaveBeenCalled();
    expect(ViewOnlyNotice.mock.lastCall?.[0]).toEqual({ reason: "view_only" });
  });

  it("lets everyone else start and close deployments", () => {
    const { DeploymentsCollection } = setup({ hasPageResults: true });

    expect(screen.getByRole("link", { name: /New deployment/ })).toBeInTheDocument();
    expect(DeploymentsCollection.mock.lastCall?.[0]).toMatchObject({ isSelectable: true });
  });

  it("lists every deployment under the page title when no project is in scope", () => {
    const { useDeploymentsListModel, useUnplacedApps, NextSeo, newDeploymentUrl } = setup({});

    expect(useDeploymentsListModel).toHaveBeenCalledWith({ projectId: undefined });
    expect(useUnplacedApps).toHaveBeenCalledWith({ projectId: undefined });
    expect(NextSeo.mock.lastCall?.[0]).toEqual({ title: "Deployments" });
    expect(newDeploymentUrl).toHaveBeenCalledWith({ projectId: undefined });
  });

  describe("while git deployments have no deployment yet", () => {
    it("renders them in the collection on the first page, even before any deployment row", () => {
      const unplacedApps = [buildApp(), buildApp()];
      const { DeploymentsCollection } = setup({ hasPageResults: false, pageIndex: 0, search: "" }, { unplacedApps });

      expect(DeploymentsCollection.mock.lastCall?.[0]).toMatchObject({ unplacedApps });
    });

    it("keeps them off a later page", () => {
      const { DeploymentsCollection } = setup({ hasPageResults: true, pageIndex: 1 }, { unplacedApps: [buildApp()] });

      expect(DeploymentsCollection.mock.lastCall?.[0]).toMatchObject({ unplacedApps: [] });
    });

    it("keeps them out of a search", () => {
      const { DeploymentsCollection } = setup({ hasPageResults: true, pageIndex: 0, search: "acme", isSearching: true }, { unplacedApps: [buildApp()] });

      expect(DeploymentsCollection.mock.lastCall?.[0]).toMatchObject({ unplacedApps: [] });
    });

    it("renders no collection for an empty later page, whatever git deployments exist", () => {
      const { DeploymentsCollection } = setup({ hasPageResults: false, pageIndex: 1 }, { unplacedApps: [buildApp()] });

      expect(DeploymentsCollection).not.toHaveBeenCalled();
    });

    it("shows them instead of the empty state once the list settled without active deployments", () => {
      const { DeploymentsEmptyState, ViewOnlyNotice, DeploymentsCollection } = setup(
        { hasSettledWithoutActiveDeployments: true, hasPageResults: false },
        { unplacedApps: [buildApp()] }
      );

      expect(DeploymentsEmptyState).not.toHaveBeenCalled();
      expect(ViewOnlyNotice).not.toHaveBeenCalled();
      expect(DeploymentsCollection).toHaveBeenCalled();
    });

    it("offers the New deployment link the empty state would otherwise have offered once the first load is over", () => {
      setup({ showNewDeploymentLink: false, hasSettledWithoutActiveDeployments: true, isInitialLoad: false }, { unplacedApps: [buildApp()] });

      expect(screen.getByRole("link", { name: /New deployment/ })).toBeInTheDocument();
    });

    it("holds the New deployment link back during the first load", () => {
      setup({ showNewDeploymentLink: false, isInitialLoad: true }, { unplacedApps: [buildApp()] });

      expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
    });

    it("offers no New deployment link to a caller who may deploy into no project", () => {
      setup({ showNewDeploymentLink: false, isInitialLoad: false }, { unplacedApps: [buildApp()], access: { canDeployAnywhere: false } });

      expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
    });
  });

  it("hides the whole header until a wallet exists", () => {
    setup({ hasWallet: false, hasAnyDeployment: true });

    expect(screen.queryByRole("heading", { name: "Deployments" })).not.toBeInTheDocument();
  });

  it("titles the page once a wallet exists", () => {
    setup({ hasWallet: true });

    expect(screen.getByRole("heading", { name: "Deployments" })).toBeInTheDocument();
  });

  it("hides search and the view toggle for an account with nothing to look through", () => {
    setup({ hasAnyDeployment: false, isSearching: false });

    expect(screen.queryByRole("textbox", { name: "Search deployments" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Grid view" })).not.toBeInTheDocument();
  });

  it("leaves the New deployment link to the empty state, which offers a button of its own", () => {
    setup({ showNewDeploymentLink: false, hasSettledWithoutActiveDeployments: true });

    expect(screen.queryByRole("link", { name: /New deployment/ })).not.toBeInTheDocument();
  });

  it("keeps the New deployment link on screen for an account the empty state will not cover", () => {
    setup({ hasAnyDeployment: false, showNewDeploymentLink: true, showArchiveError: true });

    expect(screen.getByRole("link", { name: /New deployment/ })).toBeInTheDocument();
  });

  it("keeps search and the New deployment link on screen while a search matched nothing", () => {
    setup({ hasAnyDeployment: true, isSearching: true, search: "acme", showNoSearchResults: true });

    expect(screen.getByRole("textbox", { name: "Search deployments" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /New deployment/ })).toBeInTheDocument();
  });

  it("reports what the reader typed", async () => {
    const { changeSearch } = setup({ hasAnyDeployment: true });

    await userEvent.type(screen.getByRole("textbox", { name: "Search deployments" }), "a");

    expect(changeSearch).toHaveBeenCalledWith("a");
  });

  it("offers a clear button only once something is typed", () => {
    setup({ hasAnyDeployment: true, search: "" });

    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  });

  it("clears the search on demand", async () => {
    const { changeSearch } = setup({ hasAnyDeployment: true, search: "acme" });

    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(changeSearch).toHaveBeenCalledWith("");
  });

  it("switches to the list view on demand", async () => {
    const { changeViewMode } = setup({ hasAnyDeployment: true, viewMode: "grid" });

    await userEvent.click(screen.getByRole("radio", { name: "List view" }));

    expect(changeViewMode).toHaveBeenCalledWith("list");
  });

  it("disables the New deployment link while the chain is down", () => {
    setup({ hasAnyDeployment: true }, { isBlockchainDown: true });

    expect(screen.getByRole("link", { name: /New deployment/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("link", { name: /New deployment/ })).toHaveClass("pointer-events-none", "opacity-50");
  });

  it("leaves the New deployment link enabled while the chain is up", () => {
    setup({ hasAnyDeployment: true }, { isBlockchainDown: false });

    expect(screen.getByRole("link", { name: /New deployment/ })).toHaveAttribute("aria-disabled", "false");
    expect(screen.getByRole("link", { name: /New deployment/ })).not.toHaveClass("pointer-events-none");
    expect(screen.getByRole("link", { name: /New deployment/ })).not.toHaveClass("opacity-50");
  });

  it("drops any staged SDL when a new deployment is started", async () => {
    const { startNewDeployment } = setup({ hasAnyDeployment: true });

    await userEvent.click(screen.getByRole("link", { name: /New deployment/ }));

    expect(startNewDeployment).toHaveBeenCalled();
  });

  it("keeps the staged SDL when the New deployment link is activated while the chain is down", () => {
    const { startNewDeployment } = setup({ hasAnyDeployment: true }, { isBlockchainDown: true });

    const isNavigating = fireEvent.click(screen.getByRole("link", { name: /New deployment/ }));

    expect(startNewDeployment).not.toHaveBeenCalled();
    expect(isNavigating).toBe(false);
  });

  it("offers the bulk close only while something is selected", () => {
    setup({ selectedItemIds: [] });

    expect(screen.queryByRole("button", { name: /Close selected/ })).not.toBeInTheDocument();
  });

  it("counts the selection in the bulk close label", async () => {
    const { closeSelectedDeployments } = setup({ selectedItemIds: ["100", "101"] });

    await userEvent.click(screen.getByRole("button", { name: "Close selected (2)" }));

    expect(closeSelectedDeployments).toHaveBeenCalled();
  });

  it("clears the selection on demand", async () => {
    const { clearSelection } = setup({ selectedItemIds: ["100"] });

    await userEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(clearSelection).toHaveBeenCalled();
  });

  it("offers a retry when the deployments query failed", async () => {
    const { refetchDeployments } = setup({ showErrorState: true });

    expect(screen.getByText("Couldn't load deployments.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));

    expect(refetchDeployments).toHaveBeenCalled();
  });

  it("renders no error state when the query succeeded", () => {
    setup({ showErrorState: false });

    expect(screen.queryByText("Couldn't load deployments.")).not.toBeInTheDocument();
  });

  it("hands a failed archive query to the archive section to report on", () => {
    const { DeploymentArchive, refetchDeployments } = setup({ showArchiveError: true, hasPageResults: true });

    expect(DeploymentArchive).toHaveBeenCalledWith(
      expect.objectContaining({ isError: true, isRetrying: false, onRetry: refetchDeployments }),
      expect.anything()
    );
  });

  it("offers the onboarding empty state to an account with nothing deployed", () => {
    const { DeploymentsEmptyState } = setup({ hasSettledWithoutActiveDeployments: true, archiveTotal: 0 });

    expect(DeploymentsEmptyState).toHaveBeenCalledWith(expect.objectContaining({ hasDeployments: false, showTemplatesButton: true }), expect.anything());
  });

  it("tells an account whose deployments are all closed that none are active", () => {
    const { DeploymentsEmptyState } = setup({ hasSettledWithoutActiveDeployments: true, archiveTotal: 1, hasAnyArchived: true });

    expect(DeploymentsEmptyState).toHaveBeenCalledWith(expect.objectContaining({ hasDeployments: true, showTemplatesButton: false }), expect.anything());
  });

  it("renders no empty state while the model is still resolving", () => {
    const { DeploymentsEmptyState } = setup({ hasSettledWithoutActiveDeployments: false });

    expect(DeploymentsEmptyState).not.toHaveBeenCalled();
  });

  it("asks the collection for placeholders on the very first load", () => {
    const { DeploymentsCollection } = setup({ hasPageResults: false, isInitialLoad: true, isLoadingDeployments: true });

    expect(DeploymentsCollection).toHaveBeenCalledWith(expect.objectContaining({ isLoading: true }), expect.anything());
  });

  it("leaves a later fetch to the progress bar rather than showing placeholders again", () => {
    setup({ hasPageResults: false, isInitialLoad: false, isLoadingDeployments: true });

    expect(screen.queryByTestId("deployment-placeholder")).not.toBeInTheDocument();
    expect(screen.queryByText("collection")).not.toBeInTheDocument();
  });

  it("keeps the rows on screen rather than placeholders while a later page loads", () => {
    const { DeploymentsCollection } = setup({ hasPageResults: true, isInitialLoad: false, isLoadingDeployments: true });

    expect(DeploymentsCollection).toHaveBeenCalledWith(expect.objectContaining({ isLoading: false }), expect.anything());
  });

  it("hands the collection everything it needs to render and act on a page", () => {
    const deployments = [namedDeployment("100"), namedDeployment("101")];
    const closingDseqs = new Set(["101"]);
    const { DeploymentsCollection, selectItem, refetchDeployments } = setup({
      hasPageResults: true,
      pageDeployments: deployments,
      viewMode: "list",
      selectedItemIds: ["100"],
      closingDseqs
    });

    expect(DeploymentsCollection).toHaveBeenCalledWith(
      expect.objectContaining({
        deployments,
        viewMode: "list",
        isSelectable: true,
        selectedIds: ["100"],
        closingDseqs,
        onSelect: selectItem,
        onDeploymentClosed: refetchDeployments
      }),
      expect.anything()
    );
  });

  it("renders no collection when the page is empty", () => {
    const { DeploymentsCollection } = setup({ hasPageResults: false });

    expect(DeploymentsCollection).not.toHaveBeenCalled();
  });

  it("renders the deployments still being created even while the page has no rows yet", () => {
    const creatingDeployments = [{ dseq: "300", name: null }];
    const { DeploymentsCollection } = setup({ hasPageResults: false, creatingDeployments });

    expect(DeploymentsCollection).toHaveBeenCalledWith(expect.objectContaining({ creatingDeployments }), expect.anything());
  });

  it("says so when a search matched nothing anywhere", () => {
    setup({ showNoSearchResults: true });

    expect(screen.getByText("No deployment found.")).toBeInTheDocument();
  });

  it("stays quiet about no results when the search matched something", () => {
    setup({ showNoSearchResults: false });

    expect(screen.queryByText("No deployment found.")).not.toBeInTheDocument();
  });

  it("hides pagination when there is no page to move through", () => {
    setup({ hasPageResults: false });

    expect(screen.queryByRole("link", { name: "Go to next page" })).not.toBeInTheDocument();
  });

  it("keeps the pager off screen when everything fits on one page", () => {
    setup({ hasPageResults: true, isPaginated: false, showPageSizeSelector: false, pageIndex: 0, hasNextPage: false });

    expect(screen.queryByRole("link", { name: "Go to next page" })).not.toBeInTheDocument();
    expect(screen.queryByText("Rows per page")).not.toBeInTheDocument();
  });

  it("keeps the rows-per-page selector on screen once the page size has outgrown the pager", () => {
    setup({ hasPageResults: true, isPaginated: false, showPageSizeSelector: true, pageIndex: 0, hasNextPage: false });

    expect(screen.getByText("Rows per page")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Go to next page" })).not.toBeInTheDocument();
  });

  it("disables Previous on the first page of a run", () => {
    setup({ hasPageResults: true, isPaginated: true, showPageSizeSelector: true, pageIndex: 0, hasNextPage: true });

    expect(screen.getByRole("link", { name: "Go to previous page" })).toHaveAttribute("aria-disabled", "true");
  });

  it("disables Next on the last page of a run", () => {
    setup({ hasPageResults: true, isPaginated: true, showPageSizeSelector: true, pageIndex: 1, hasNextPage: false });

    expect(screen.getByRole("link", { name: "Go to next page" })).toHaveAttribute("aria-disabled", "true");
  });

  it("enables both directions in the middle of a run of pages", () => {
    setup({ hasPageResults: true, isPaginated: true, showPageSizeSelector: true, pageIndex: 1, hasNextPage: true });

    expect(screen.getByRole("link", { name: "Go to previous page" })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("link", { name: "Go to next page" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("pages forward and back on demand", async () => {
    const { goToNextPage, goToPreviousPage } = setup({ hasPageResults: true, isPaginated: true, showPageSizeSelector: true, pageIndex: 1, hasNextPage: true });

    await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));
    await userEvent.click(screen.getByRole("link", { name: "Go to previous page" }));

    expect(goToNextPage).toHaveBeenCalled();
    expect(goToPreviousPage).toHaveBeenCalled();
  });

  it("always offers the archive, whatever the active list is doing", () => {
    const archivePageDeployments = [namedDeployment("200")];
    const { DeploymentArchive } = setup({ hasPageResults: false, archivePageDeployments, viewMode: "grid" });

    expect(DeploymentArchive).toHaveBeenCalledWith(expect.objectContaining({ deployments: archivePageDeployments, viewMode: "grid" }), expect.anything());
  });

  it("hands the archive its page alongside the count of everything closed", () => {
    const { DeploymentArchive } = setup({
      archivePageDeployments: [namedDeployment("200")],
      archiveTotal: 3
    });

    expect(DeploymentArchive).toHaveBeenCalledWith(expect.objectContaining({ totalCount: 3 }), expect.anything());
  });

  it("blocks the layout while either deployments or providers are loading", () => {
    const { Layout } = setup({ isLoadingDeployments: false, isLoadingProviders: true });

    expect(Layout).toHaveBeenCalledWith(expect.objectContaining({ isLoading: true }), expect.anything());
  });

  it("releases the layout once both have loaded", () => {
    const { Layout } = setup({ isLoadingDeployments: false, isLoadingProviders: false });

    expect(Layout).toHaveBeenCalledWith(expect.objectContaining({ isLoading: false }), expect.anything());
  });

  function namedDeployment(dseq: string) {
    return mock<ListedDeploymentDto>({ dseq, state: "closed" });
  }

  it("stops a search longer than the api accepts from being entered at all", () => {
    setup({ hasAnyDeployment: true });

    expect(screen.getByRole("textbox", { name: "Search deployments" })).toHaveAttribute("maxlength", String(MAX_SEARCH_LENGTH));
  });

  it("tells the reader to narrow the list when the api refused to search it", () => {
    setup({ hasAnyDeployment: true, isSearching: true, search: "acme", showSearchTooBroad: true });

    expect(screen.getByText(/Too many deployments to search through/)).toBeInTheDocument();
  });

  it("hands a refused archive search to the archive rather than the active list", () => {
    const { DeploymentArchive } = setup({ hasAnyDeployment: true, isSearching: true, search: "acme", showArchiveSearchTooBroad: true });

    expect(DeploymentArchive).toHaveBeenCalledWith(expect.objectContaining({ isSearchTooBroad: true }), expect.anything());
    expect(screen.queryByText(/Too many deployments to search through/)).not.toBeInTheDocument();
  });

  function setup(
    modelOverrides: Partial<Model>,
    options: {
      isBlockchainDown?: boolean;
      project?: DeploymentsListProject;
      canChangeDeployments?: boolean;
      access?: Partial<ReturnType<typeof DEPENDENCIES.useProjectAccess>>;
      accountStatus?: AccountStatus;
      unplacedApps?: App[];
    } = {}
  ) {
    const changeSearch = vi.fn();
    const changeViewMode = vi.fn();
    const refetchDeployments = vi.fn();
    const selectItem = vi.fn();
    const clearSelection = vi.fn();
    const closeSelectedDeployments = vi.fn();
    const startNewDeployment = vi.fn();
    const changePageSize = vi.fn();
    const goToPreviousPage = vi.fn();
    const goToNextPage = vi.fn();
    const goToPreviousArchivePage = vi.fn();
    const goToNextArchivePage = vi.fn();

    const model: Model = {
      hasWallet: true,
      providers: [],
      viewMode: "grid",
      changeViewMode,
      search: "",
      isSearching: false,
      changeSearch,
      pageDeployments: [],
      creatingDeployments: [],
      activeTotal: null,
      archiveTotal: 0,
      hasAnyArchived: false,
      archivePageDeployments: [],
      isLoadingDeployments: false,
      isLoadingProviders: false,
      isError: false,
      refetchDeployments,
      hasPageResults: false,
      hasAnyDeployment: true,
      hasSettledWithoutActiveDeployments: false,
      showNewDeploymentLink: true,
      showErrorState: false,
      showArchiveError: false,
      isRetryingArchive: false,
      showSearchTooBroad: false,
      showArchiveSearchTooBroad: false,
      showNoSearchResults: false,
      pageIndex: 0,
      pageSize: 12,
      changePageSize,
      goToPreviousPage,
      goToNextPage,
      hasNextPage: false,
      isPaginated: false,
      archivePageIndex: 0,
      hasNextArchivePage: false,
      isArchivePaginated: false,
      goToPreviousArchivePage,
      goToNextArchivePage,
      showPageSizeSelector: false,
      isInitialLoad: false,
      closingDseqs: new Set(),
      selectedItemIds: [],
      selectItem,
      clearSelection,
      closeSelectedDeployments,
      startNewDeployment,
      ...modelOverrides
    };

    const useDeploymentsListModel = vi.fn<typeof DEPENDENCIES.useDeploymentsListModel>(() => model);
    const useBlockchainStatus: typeof DEPENDENCIES.useBlockchainStatus = () =>
      mock<ReturnType<typeof DEPENDENCIES.useBlockchainStatus>>({ isBlockchainDown: options.isBlockchainDown ?? false });
    const newDeploymentUrl = vi.fn(() => "/new-deployment");
    const useNewDeploymentUrl: typeof DEPENDENCIES.useNewDeploymentUrl = () => newDeploymentUrl;
    const NextSeo = vi.fn<typeof DEPENDENCIES.NextSeo>(() => <></>);
    const useProjectsUi: typeof DEPENDENCIES.useProjectsUi = () =>
      mock<ReturnType<typeof DEPENDENCIES.useProjectsUi>>({ canChangeDeployments: options.canChangeDeployments ?? true });
    const canManageDeployments = vi.fn(() => true);
    const useProjectAccess: typeof DEPENDENCIES.useProjectAccess = () =>
      mock<ReturnType<typeof DEPENDENCIES.useProjectAccess>>({
        isLoading: false,
        canManageDeployments,
        canDeployAnywhere: true,
        hasNoProjects: false,
        isError: false,
        ...options.access
      });
    const ViewOnlyNotice = vi.fn((_props: { reason: string }) => <div>view only</div>);
    const useUnplacedApps = vi.fn<typeof DEPENDENCIES.useUnplacedApps>(() => options.unplacedApps ?? []);

    const Layout = vi.fn(({ children }: { children?: React.ReactNode; isLoading?: boolean }) => <div>{children}</div>);
    const DeploymentsEmptyState = vi.fn((_props: DeploymentsEmptyStateProps) => <div>empty state</div>);
    const DeploymentsCollection = vi.fn((_props: DeploymentsCollectionProps) => <div>collection</div>);
    const DeploymentArchive = vi.fn(() => <div>archive</div>);
    const RecentActivity = vi.fn(() => <section aria-label="Recent activity" />);
    const ProjectReservationStrip = vi.fn((_props: { deployments: ListedDeploymentDto[] }) => <p>reservation strip</p>);

    render(
      <DeploymentsList
        project={options.project}
        dependencies={MockComponents(DEPENDENCIES, {
          useDeploymentsListModel,
          useBlockchainStatus,
          useNewDeploymentUrl,
          useProjectAccess,
          Layout,
          DeploymentsEmptyState,
          ViewOnlyNotice,
          DeploymentsCollection,
          DeploymentArchive,
          RecentActivity,
          ProjectReservationStrip,
          NextSeo,
          useProjectsUi,
          useUnplacedApps,
          AccountSpendGate: accountActionGatesFor(options.accountStatus ?? "active").AccountSpendGate
        })}
      />
    );

    return {
      canManageDeployments,
      ViewOnlyNotice,
      changeSearch,
      changeViewMode,
      refetchDeployments,
      selectItem,
      clearSelection,
      closeSelectedDeployments,
      startNewDeployment,
      changePageSize,
      goToPreviousPage,
      goToNextPage,
      Layout,
      DeploymentsEmptyState,
      DeploymentsCollection,
      DeploymentArchive,
      RecentActivity,
      ProjectReservationStrip,
      NextSeo,
      useDeploymentsListModel,
      useUnplacedApps,
      newDeploymentUrl
    };
  }
});
