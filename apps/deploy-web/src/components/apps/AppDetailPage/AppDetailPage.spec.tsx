import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { App } from "../appBuild/appBuild";
import type { DEPENDENCIES } from "./AppDetailPage";
import { AppDetailPage } from "./AppDetailPage";

import { render, screen, within } from "@testing-library/react";
import { buildApp } from "@tests/seeders/app";

describe(AppDetailPage.name, () => {
  it("reads the App the page is for", () => {
    const { useAppQuery } = setup({});

    expect(useAppQuery).toHaveBeenCalledWith("app-1");
  });

  it("shows the page loading while the App loads", () => {
    const { Layout, NotFoundPage, AppOverview, replace } = setup({ isLoading: true });

    expect(Layout).toHaveBeenCalled();
    expect(Layout.mock.lastCall?.[0]).toEqual({ background: "dots", isLoading: true, disableContainer: true });
    expect(NotFoundPage).not.toHaveBeenCalled();
    expect(AppOverview).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("says the App was not found when there is none", () => {
    const { Layout, NotFoundPage, AppOverview } = setup({ app: undefined });

    expect(NotFoundPage).toHaveBeenCalled();
    expect(Layout).not.toHaveBeenCalled();
    expect(AppOverview).not.toHaveBeenCalled();
  });

  it("opens the Builds tab of the deployment production runs as, staying on the loading page meanwhile", () => {
    const { replace, Layout, NotFoundPage, AppOverview } = setup({ app: buildDetailApp({ productionDeploymentId: "1234567" }) });

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/deployments/1234567?tab=BUILDS");
    expect(Layout.mock.lastCall?.[0]).toEqual({ background: "dots", isLoading: true, disableContainer: true });
    expect(NotFoundPage).not.toHaveBeenCalled();
    expect(AppOverview).not.toHaveBeenCalled();
  });

  it("opens the deployment once the App it waited for turns out to have one", () => {
    const { replace, showApp } = setup({ isLoading: true });
    expect(replace).not.toHaveBeenCalled();

    showApp(buildDetailApp({ productionDeploymentId: "1234567" }));

    expect(replace).toHaveBeenCalledWith("/deployments/1234567?tab=BUILDS");
  });

  it("stays on the App while it has no deployment of its own", () => {
    const { replace, Layout, NotFoundPage } = setup({});

    expect(replace).not.toHaveBeenCalled();
    expect(Layout.mock.lastCall?.[0]).toMatchObject({ background: "dots", disableContainer: true });
    expect(Layout.mock.lastCall?.[0]).not.toHaveProperty("isLoading");
    expect(NotFoundPage).not.toHaveBeenCalled();
  });

  it("names the App under Deployments and links its repository on GitHub", () => {
    const { NextSeo } = setup({});

    expect(NextSeo.mock.lastCall?.[0]).toEqual({ title: "web" });
    expect(screen.getByRole("heading", { level: 1, name: "web" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Deployments" })).toHaveAttribute("href", "/deployments");
    const repository = screen.getByRole("link", { name: "acme/web" });
    expect(repository).toHaveAttribute("href", "https://github.com/acme/web");
    expect(repository).toHaveAttribute("target", "_blank");
  });

  it("links to the production address", () => {
    setup({ app: buildDetailApp({ productionUrl: "https://web.example.com" }) });

    const visit = screen.getByRole("link", { name: "Visit" });
    expect(visit).toHaveAttribute("href", "https://web.example.com");
    expect(visit).toHaveAttribute("target", "_blank");
    expect(visit).toHaveClass("h-8", "border", "gap-1.5");
  });

  it("leaves out the Visit link while production has no address", () => {
    setup({ app: buildDetailApp({ productionUrl: null }) });

    expect(screen.queryByRole("link", { name: "Visit" })).not.toBeInTheDocument();
  });

  it("shows the overview of the App", () => {
    const app = buildDetailApp({});
    const { AppOverview } = setup({ app });

    expect(AppOverview).toHaveBeenCalled();
    expect(AppOverview.mock.lastCall?.[0]).toEqual({ app });
    expect(screen.getByText("overview of web")).toBeInTheDocument();
  });

  function buildDetailApp(overrides: Partial<App>) {
    return buildApp({
      id: "app-1",
      name: "web",
      repository: "acme/web",
      productionUrl: "https://web.example.com",
      productionDeploymentId: null,
      ...overrides
    });
  }

  function setup(input: { app?: App; isLoading?: boolean }) {
    let app = "app" in input ? input.app : buildDetailApp({});
    let isLoading = input.isLoading ?? false;
    const replace = vi.fn();
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const NotFoundPage = vi.fn<typeof DEPENDENCIES.NotFoundPage>(() => <p>App not found</p>);
    const NextSeo = vi.fn<typeof DEPENDENCIES.NextSeo>(() => <></>);
    const AppOverview = vi.fn<typeof DEPENDENCIES.AppOverview>(props => <p>overview of {props.app.name}</p>);
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ replace });
    const useAppQuery = vi.fn<typeof DEPENDENCIES.useAppQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useAppQuery>>(), { data: isLoading ? undefined : app, isLoading })
    );
    const dependencies: typeof DEPENDENCIES = { Layout, NotFoundPage, NextSeo, AppOverview, useRouter: () => router, useAppQuery };
    const page = () => <AppDetailPage appId="app-1" dependencies={dependencies} />;
    const view = render(page());

    function showApp(nextApp: App) {
      app = nextApp;
      isLoading = false;
      view.rerender(page());
    }

    return { replace, Layout, NotFoundPage, NextSeo, AppOverview, useAppQuery, showApp };
  }
});
