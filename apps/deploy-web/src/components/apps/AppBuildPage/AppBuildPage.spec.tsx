import { useEffect, useState } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, onTestFinished, vi } from "bun:test";

import type { App } from "../appBuild/appBuild";
import { AppBuildPage, DEPENDENCIES } from "./AppBuildPage";

import { render, screen, within } from "@testing-library/react";
import type { AppBuildWithLogs } from "@tests/seeders/app";
import { buildApp, buildAppBuildWithLogs } from "@tests/seeders/app";
import { MockComponents } from "@tests/unit/mocks";

const COMMIT_SHA = "8f3c2a91d04e5b6c7a8d9e0f1a2b3c4d5e6f7a8b";

describe(AppBuildPage.name, () => {
  it("reads the App and the build the page is for", () => {
    const { useAppQuery, useAppBuildQuery } = setup({});

    expect(useAppQuery).toHaveBeenCalledWith("app-1");
    expect(useAppBuildQuery).toHaveBeenCalledWith("app-1", "build-1");
  });

  it.each([
    { case: "the App", isAppLoading: true, isBuildLoading: false },
    { case: "the build", isAppLoading: false, isBuildLoading: true }
  ])("waits for $case before drawing the page", ({ isAppLoading, isBuildLoading }) => {
    const { Layout, NotFoundPage } = setup({ app: null, build: null, isAppLoading, isBuildLoading });

    expect(Layout).toHaveBeenCalledTimes(1);
    expect(Layout.mock.lastCall?.[0]).toEqual({ background: "dots", isLoading: true, disableContainer: true });
    expect(NotFoundPage).not.toHaveBeenCalled();
  });

  it.each([
    { case: "App", app: null, build: buildAppBuildWithLogs() },
    { case: "build", app: buildApp(), build: null }
  ])("is not found when the $case does not exist", ({ app, build }) => {
    const { Layout, NotFoundPage } = setup({ app, build });

    expect(NotFoundPage).toHaveBeenCalled();
    expect(Layout).not.toHaveBeenCalled();
  });

  it("titles the page with the commit and puts it under its App", () => {
    const { Layout, NextSeo } = setup({
      app: buildApp({ id: "app-1", name: "storefront" }),
      build: buildAppBuildWithLogs({ commitMessage: "Add a health check\n\nThe probe hits /healthz.", status: "building" })
    });

    expect(Layout.mock.lastCall?.[0]).toMatchObject({ background: "dots", disableContainer: true });
    expect(Layout.mock.lastCall?.[0]).not.toHaveProperty("isLoading");
    expect(NextSeo.mock.lastCall?.[0]).toEqual({ title: "Add a health check · storefront" });
    expect(screen.getByRole("heading", { level: 1, name: "Add a health check" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "storefront" })).toHaveAttribute("href", "/apps/app-1");
    expect(screen.getByText("Building")).toHaveAttribute("data-status", "building");
  });

  it("describes the commit, branch, trigger, author and duration of the deployment", () => {
    setup({
      build: buildAppBuildWithLogs({
        commitSha: COMMIT_SHA,
        branch: "release",
        trigger: "manual",
        commitAuthor: "Ada Lovelace",
        startedAt: "2026-12-05T10:00:00.000Z",
        finishedAt: "2026-12-05T10:02:05.000Z"
      })
    });

    expect(detailsOf()).toEqual({ Commit: "8f3c2a9 by Ada Lovelace", Branch: "release", Trigger: "Redeploy", Duration: "2m 5s" });
  });

  it("shows only the commit of a deployment without a commit author", () => {
    setup({ build: buildAppBuildWithLogs({ trigger: "push", commitSha: "8f3c2a9d1e", commitAuthor: null }) });

    expect(detailsOf()).toMatchObject({ Commit: "8f3c2a9", Trigger: "Push" });
  });

  it("says a deployment that has not finished is in progress", () => {
    setup({ build: buildAppBuildWithLogs({ status: "building", startedAt: "2026-12-05T10:00:00.000Z", finishedAt: null }) });

    expect(detailsOf().Duration).toBe("In progress");
  });

  describe("progress", () => {
    it("highlights the first step of a queued deployment", () => {
      setup({ build: buildAppBuildWithLogs({ status: "queued" }) });

      expect(progressSteps()).toEqual([
        { label: "Queued", current: "step", checked: false, states: ["border-foreground", "text-foreground"] },
        { label: "Build", current: null, checked: false, states: ["text-muted-foreground"] },
        { label: "Deploy", current: null, checked: false, states: ["text-muted-foreground"] },
        { label: "Ready", current: null, checked: false, states: ["text-muted-foreground"] }
      ]);
    });

    it("checks the steps a building deployment has passed and highlights the one it is on", () => {
      setup({ build: buildAppBuildWithLogs({ status: "building" }) });

      expect(progressSteps()).toEqual([
        { label: "Queued", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Build", current: "step", checked: false, states: ["border-foreground", "text-foreground"] },
        { label: "Deploy", current: null, checked: false, states: ["text-muted-foreground"] },
        { label: "Ready", current: null, checked: false, states: ["text-muted-foreground"] }
      ]);
    });

    it("checks the steps a deploying deployment has passed and highlights the one it is on", () => {
      setup({ build: buildAppBuildWithLogs({ status: "deploying" }) });

      expect(progressSteps()).toEqual([
        { label: "Queued", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Build", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Deploy", current: "step", checked: false, states: ["border-foreground", "text-foreground"] },
        { label: "Ready", current: null, checked: false, states: ["text-muted-foreground"] }
      ]);
    });

    it("checks every step of a ready deployment", () => {
      setup({ build: buildAppBuildWithLogs({ status: "ready" }) });

      expect(progressSteps()).toEqual([
        { label: "Queued", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Build", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Deploy", current: null, checked: true, states: ["border-green-600/40", "text-foreground"] },
        { label: "Ready", current: "step", checked: true, states: ["border-green-600/40", "text-foreground"] }
      ]);
    });

    it("draws every step as a pill", () => {
      setup({ build: buildAppBuildWithLogs({ status: "building" }) });

      within(screen.getByRole("list", { name: "Progress" }))
        .getAllByRole("listitem")
        .forEach(step => expect(step).toHaveClass("flex", "rounded-full", "border"));
    });

    it.each(["failed", "cancelled"] as const)("leaves the progress out of a %s deployment", status => {
      setup({ build: buildAppBuildWithLogs({ status }) });

      expect(screen.queryByRole("list", { name: "Progress" })).not.toBeInTheDocument();
    });
  });

  describe("error", () => {
    it("explains why a deployment failed", () => {
      setup({ build: buildAppBuildWithLogs({ status: "failed", error: "The build exited with code 1." }) });

      const alert = screen.getByRole("alert");
      expect(within(alert).getByRole("heading", { name: "This deployment failed" })).toBeInTheDocument();
      expect(within(alert).getByText("The build exited with code 1.")).toBeInTheDocument();
      expect(alert).toHaveClass("text-destructive");
    });

    it("explains why a deployment was cancelled", () => {
      setup({ build: buildAppBuildWithLogs({ status: "cancelled", error: "A newer push replaced this deployment." }) });

      const alert = screen.getByRole("alert");
      expect(within(alert).getByRole("heading", { name: "This deployment was cancelled" })).toBeInTheDocument();
      expect(within(alert).getByText("A newer push replaced this deployment.")).toBeInTheDocument();
      expect(alert).not.toHaveClass("text-destructive");
    });

    it("shows no error for a deployment that has none", () => {
      setup({ build: buildAppBuildWithLogs({ status: "ready", error: null }) });

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("visit", () => {
    it("links to the address of the deployment production is running", () => {
      setup({ app: buildApp({ productionUrl: "https://storefront.example.com" }), build: buildAppBuildWithLogs({ isProduction: true }) });

      const visit = screen.getByRole("link", { name: "Visit" });
      expect(visit).toHaveAttribute("href", "https://storefront.example.com");
      expect(visit).toHaveAttribute("target", "_blank");
      expect(visit).toHaveAttribute("rel", "noreferrer");
      expect(visit).toHaveClass("h-8", "gap-1.5");
    });

    it("links to the App production runs as next to Visit", () => {
      setup({ app: buildApp({ id: "app-1", productionUrl: "https://storefront.example.com" }), build: buildAppBuildWithLogs({ isProduction: true }) });

      const openDeployment = screen.getByRole("link", { name: "Open deployment" });
      expect(openDeployment).toHaveAttribute("href", "/apps/app-1");
      expect(openDeployment).toHaveClass("h-8", "border");
    });

    it("leaves the links out of a deployment production is not running", () => {
      setup({ app: buildApp({ productionUrl: "https://storefront.example.com" }), build: buildAppBuildWithLogs({ isProduction: false }) });

      expect(screen.queryByRole("link", { name: "Visit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Open deployment" })).not.toBeInTheDocument();
    });

    it("leaves the links out while production has no address", () => {
      setup({ app: buildApp({ productionUrl: null }), build: buildAppBuildWithLogs({ isProduction: true }) });

      expect(screen.queryByRole("link", { name: "Visit" })).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Open deployment" })).not.toBeInTheDocument();
    });
  });

  describe("build log", () => {
    it("shows the log the build wrote", () => {
      setup({ build: buildAppBuildWithLogs({ logs: "Step 1/4 : FROM node:22\nStep 2/4 : COPY . ." }) });

      const log = screen.getByRole("region", { name: "Build log" });
      expect(within(log).getByText(/Step 1\/4 : FROM node:22\s+Step 2\/4 : COPY \. \./)).toBeInTheDocument();
    });

    it("fits the log to the window, so only the log scrolls", () => {
      const { ViewPanel } = setup({ build: buildAppBuildWithLogs({ logs: "Step 1/4 : FROM node:22" }) });

      expect(ViewPanel.mock.calls[0][0].stickToBottom).toBe(true);
      expect(within(screen.getByRole("region", { name: "Build log" })).getByText("Step 1/4 : FROM node:22")).toBeInTheDocument();
    });

    it("explains that a rollback has nothing to build", () => {
      setup({ build: buildAppBuildWithLogs({ trigger: "rollback", status: "deploying", logs: "" }) });

      expect(
        within(screen.getByRole("region", { name: "Build log" })).getByText("A rollback deploys an image that was already built, so there is nothing to build.")
      ).toBeInTheDocument();
    });

    it.each(["queued", "building", "deploying"] as const)("waits for the build of a %s deployment to start", status => {
      setup({ build: buildAppBuildWithLogs({ trigger: "push", status, logs: "" }) });

      expect(within(screen.getByRole("region", { name: "Build log" })).getByText("Waiting for the build to start…")).toBeInTheDocument();
    });

    it.each(["ready", "failed", "cancelled"] as const)("says a %s deployment ended before the build wrote anything", status => {
      setup({ build: buildAppBuildWithLogs({ trigger: "push", status, logs: "" }) });

      expect(within(screen.getByRole("region", { name: "Build log" })).getByText("This deployment ended before the build wrote anything.")).toBeInTheDocument();
    });

    it("follows the log as the build writes it", () => {
      const { scrollIntoView, showBuild } = setup({ build: buildAppBuildWithLogs({ status: "building", logs: "Step 1/4" }) });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      showBuild(buildAppBuildWithLogs({ status: "building", logs: "Step 1/4" }));
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      showBuild(buildAppBuildWithLogs({ status: "building", logs: "Step 1/4\nStep 2/4" }));
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
    });

    it("opens a finished build's log at its end", () => {
      const { scrollIntoView } = setup({ build: buildAppBuildWithLogs({ status: "failed", logs: "Step 1/4\nerror: build failed" }) });

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    });
  });

  function detailsOf() {
    const section = within(screen.getByRole("region", { name: "Deployment" }));
    const terms = section.getAllByRole("term");
    const definitions = section.getAllByRole("definition");

    return Object.fromEntries(terms.map((term, index) => [term.textContent, definitions[index].textContent]));
  }

  function progressSteps() {
    const stateClasses = ["border-green-600/40", "border-foreground", "text-muted-foreground", "text-foreground"];

    return within(screen.getByRole("list", { name: "Progress" }))
      .getAllByRole("listitem")
      .map(step => ({
        label: step.textContent,
        current: step.getAttribute("aria-current"),
        checked: step.querySelector("svg") !== null,
        states: stateClasses.filter(name => step.classList.contains(name))
      }));
  }

  function setup(input: { app?: App | null; build?: AppBuildWithLogs | null; isAppLoading?: boolean; isBuildLoading?: boolean }) {
    let build = input.build === undefined ? buildAppBuildWithLogs() : input.build;
    const app = input.app === undefined ? buildApp({ id: "app-1" }) : input.app;
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    onTestFinished(() => scrollIntoView.mockRestore());
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const NotFoundPage = vi.fn<typeof DEPENDENCIES.NotFoundPage>(() => <>not found</>);
    const NextSeo = vi.fn<typeof DEPENDENCIES.NextSeo>(() => <></>);
    const useAppQuery = vi.fn<typeof DEPENDENCIES.useAppQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppQuery>>(), {
        data: input.isAppLoading ? undefined : (app ?? undefined),
        isLoading: input.isAppLoading ?? false
      })
    );
    const useAppBuildQuery = vi.fn<typeof DEPENDENCIES.useAppBuildQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppBuildQuery>>(), {
        data: input.isBuildLoading ? undefined : (build ?? undefined),
        isLoading: input.isBuildLoading ?? false
      })
    );
    const ViewPanel = vi.fn<typeof DEPENDENCIES.ViewPanel>(function ViewPanelShowingChildrenOnceMeasured({ children }) {
      const [isMeasured, setIsMeasured] = useState(false);
      useEffect(() => setIsMeasured(true), []);

      return <>{isMeasured ? children : null}</>;
    });
    const dependencies = MockComponents(DEPENDENCIES, { Layout, NotFoundPage, NextSeo, ViewPanel, useAppQuery, useAppBuildQuery });
    const page = () => <AppBuildPage appId="app-1" buildId="build-1" dependencies={dependencies} />;
    const view = render(page());

    function showBuild(nextBuild: AppBuildWithLogs) {
      build = nextBuild;
      view.rerender(page());
    }

    return { Layout, NotFoundPage, NextSeo, ViewPanel, useAppQuery, useAppBuildQuery, scrollIntoView, showBuild };
  }
});
