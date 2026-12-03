import { createStore, Provider } from "jotai";
import type { Mock } from "vitest";
import { describe, expect, it, vi } from "vitest";

import type { ListedDeploymentDto } from "@src/types/deployment";
import { DEPENDENCIES, DeploymentArchive } from "./DeploymentArchive";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe("DeploymentArchive", () => {
  it("lists the archived deployments under a count of the whole archive without waiting for a click", () => {
    const { DeploymentsCollection } = setup({ count: 5 });

    expect(screen.getByRole("button", { name: /Archive \/\/ 5 closed/ })).toHaveAttribute("data-state", "open");
    expect(lastRenderedDeployments(DeploymentsCollection)).toHaveLength(5);
  });

  it("lists only the page it was given, counting the whole archive in the header", () => {
    const { DeploymentsCollection } = setup({ count: 10, totalCount: 38 });

    expect(screen.getByRole("button", { name: /Archive \/\/ 38 closed/ })).toBeInTheDocument();
    expect(lastRenderedDeployments(DeploymentsCollection)).toHaveLength(10);
  });

  it("pages through the archive on demand", async () => {
    const { onNextPage, onPreviousPage } = setup({ count: 10, totalCount: 38, isPaginated: true, hasNextPage: true, pageIndex: 1 });

    await userEvent.click(screen.getByRole("link", { name: "Go to next page" }));
    await userEvent.click(screen.getByRole("link", { name: "Go to previous page" }));

    expect(onNextPage).toHaveBeenCalled();
    expect(onPreviousPage).toHaveBeenCalled();
  });

  it("opens the way back once there is a page to go back to", () => {
    setup({ count: 10, totalCount: 38, isPaginated: true, hasNextPage: true, pageIndex: 1 });

    expect(screen.getByRole("link", { name: "Go to previous page" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("offers no pagination when the archive fits on a single page", () => {
    setup({ count: 5, totalCount: 5 });

    expect(screen.queryByRole("link", { name: "Go to next page" })).not.toBeInTheDocument();
  });

  it("blocks the way back from the first page and the way on from the last", () => {
    setup({ count: 10, totalCount: 38, isPaginated: true, hasNextPage: false });

    expect(screen.getByRole("link", { name: "Go to previous page" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("link", { name: "Go to next page" })).toHaveAttribute("aria-disabled", "true");
  });

  it("hides the archived deployments once collapsed", async () => {
    setup({ count: 2 });

    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));

    expect(screen.getByRole("button", { name: /Archive/ })).toHaveAttribute("data-state", "closed");
    expect(screen.queryByText("collection")).not.toBeInTheDocument();
  });

  it("lists the archived deployments again once reopened", async () => {
    setup({ count: 2 });

    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));
    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));

    expect(screen.getByRole("button", { name: /Archive/ })).toHaveAttribute("data-state", "open");
    expect(screen.getByText("collection")).toBeInTheDocument();
  });

  it("remembers a collapsed archive for the next visit", async () => {
    setup({ count: 2 });

    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));

    expect(localStorage.getItem("deploymentsArchiveOpen")).toBe("false");
  });

  it("remembers a reopened archive for the next visit", async () => {
    setup({ count: 2, wasOpenOnLastVisit: false });

    await userEvent.click(screen.getByRole("button", { name: /Archive/ }));

    expect(localStorage.getItem("deploymentsArchiveOpen")).toBe("true");
  });

  it("starts collapsed when the reader collapsed it on an earlier visit", () => {
    setup({ count: 2, wasOpenOnLastVisit: false });

    expect(screen.getByRole("button", { name: /Archive/ })).toHaveAttribute("data-state", "closed");
    expect(screen.queryByText("collection")).not.toBeInTheDocument();
  });

  it("renders the archive in the view the reader picked", () => {
    const { DeploymentsCollection } = setup({ count: 2, viewMode: "list" });

    expect(DeploymentsCollection).toHaveBeenLastCalledWith(expect.objectContaining({ viewMode: "list" }), expect.anything());
  });

  it("names the archive without a count when the api could not count it", () => {
    setup({ count: 3, totalCount: null });

    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(screen.queryByText(/closed/)).not.toBeInTheDocument();
  });

  it("still lists the rows it has when the count is unknown", () => {
    const { DeploymentsCollection } = setup({ count: 3, totalCount: null });

    expect(lastRenderedDeployments(DeploymentsCollection)).toHaveLength(3);
  });

  it("renders nothing when the count is unknown and no rows came back", () => {
    setup({ count: 0, totalCount: null });

    expect(screen.queryByRole("button", { name: /Archive/ })).not.toBeInTheDocument();
  });

  it("renders nothing when there is no archive to show", () => {
    setup({ count: 0 });

    expect(screen.queryByRole("button", { name: /Archive/ })).not.toBeInTheDocument();
  });

  it("owns up to a failed archive query rather than looking like an account with no history", async () => {
    const { onRetry } = setup({ count: 0, isError: true });

    expect(screen.getByText("Couldn't load closed deployments.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));

    expect(onRetry).toHaveBeenCalled();
  });

  it("says the archive failed even when it still holds deployments from an earlier fetch", () => {
    const { DeploymentsCollection } = setup({ count: 5, isError: true });

    expect(screen.getByText("Couldn't load closed deployments.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Archive \/\/ 5 closed/ })).not.toBeInTheDocument();
    expect(DeploymentsCollection).not.toHaveBeenCalled();
  });

  it("keeps the failure on screen and blocks a second Retry while the first is in flight", async () => {
    const { onRetry } = setup({ count: 0, isError: true, isRetrying: true });

    expect(screen.getByText("Couldn't load closed deployments.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Retry/ }), { pointerEventsCheck: 0 });

    expect(onRetry).not.toHaveBeenCalled();
  });

  function lastRenderedDeployments(DeploymentsCollection: Mock) {
    return DeploymentsCollection.mock.lastCall?.[0].deployments as ListedDeploymentDto[];
  }

  it("says the search was too broad rather than passing off a refused search as an empty archive", () => {
    const { DeploymentsCollection } = setup({ count: 0, totalCount: null, isSearchTooBroad: true });

    expect(screen.getByText(/Too many closed deployments to search through/)).toBeInTheDocument();
    expect(DeploymentsCollection).not.toHaveBeenCalled();
  });

  it("offers no retry for a refused search, since repeating it would be refused again", () => {
    setup({ count: 0, totalCount: null, isSearchTooBroad: true });

    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
  });

  function setup(input: {
    count: number;
    totalCount?: number | null;
    viewMode?: "grid" | "list";
    isError?: boolean;
    isSearchTooBroad?: boolean;
    isRetrying?: boolean;
    pageIndex?: number;
    isPaginated?: boolean;
    hasNextPage?: boolean;
    wasOpenOnLastVisit?: boolean;
  }) {
    localStorage.clear();
    if (input.wasOpenOnLastVisit !== undefined) {
      localStorage.setItem("deploymentsArchiveOpen", JSON.stringify(input.wasOpenOnLastVisit));
    }

    const deployments = Array.from(
      { length: input.count },
      (_, index) => ({ dseq: `${100 + index}`, state: "closed", name: `archived-${index}` }) as ListedDeploymentDto
    );
    const DeploymentsCollection = vi.fn(() => <div>collection</div>);
    const onRetry = vi.fn();
    const onPreviousPage = vi.fn();
    const onNextPage = vi.fn();

    render(
      <Provider store={createStore()}>
        <DeploymentArchive
          deployments={deployments}
          totalCount={input.totalCount === undefined ? input.count : input.totalCount}
          providers={[]}
          viewMode={input.viewMode ?? "grid"}
          isError={input.isError ?? false}
          isSearchTooBroad={input.isSearchTooBroad ?? false}
          isRetrying={input.isRetrying ?? false}
          onRetry={onRetry}
          pageIndex={input.pageIndex ?? 0}
          hasNextPage={input.hasNextPage ?? false}
          isPaginated={input.isPaginated ?? false}
          onPreviousPage={onPreviousPage}
          onNextPage={onNextPage}
          dependencies={MockComponents(DEPENDENCIES, { DeploymentsCollection })}
        />
      </Provider>
    );

    return { DeploymentsCollection, onRetry, onPreviousPage, onNextPage };
  }
});
