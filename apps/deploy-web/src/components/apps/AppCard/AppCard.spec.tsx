import { describe, expect, it } from "bun:test";

import type { App } from "../appBuild/appBuild";
import { AppCard } from "./AppCard";

import { render, screen } from "@testing-library/react";
import { buildApp, buildAppBuild } from "@tests/seeders/app";

const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

describe(AppCard.name, () => {
  it("links the App name to the App", () => {
    setup({ app: buildApp({ id: "app-1", name: "storefront" }) });

    expect(screen.getByRole("heading", { level: 2, name: "storefront" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "storefront" })).toHaveAttribute("href", "/apps/app-1");
  });

  it("opens the production address in a new tab and shows it without its scheme", () => {
    setup({ app: buildApp({ productionUrl: "https://storefront.example.com" }) });

    const address = screen.getByRole("link", { name: "storefront.example.com" });
    expect(address).toHaveAttribute("href", "https://storefront.example.com");
    expect(address).toHaveAttribute("target", "_blank");
    expect(address).toHaveAttribute("rel", "noreferrer");
  });

  it("drops a plain http scheme from the address it shows", () => {
    setup({ app: buildApp({ productionUrl: "http://storefront.example.com" }) });

    expect(screen.getByRole("link", { name: "storefront.example.com" })).toHaveAttribute("href", "http://storefront.example.com");
  });

  it("only drops a scheme that starts the address", () => {
    setup({ app: buildApp({ productionUrl: "storefront.example.com/?next=https://example.com" }) });

    expect(screen.getByRole("link", { name: "storefront.example.com/?next=https://example.com" })).toBeInTheDocument();
  });

  it("says the App has no address before it is deployed", () => {
    setup({ app: buildApp({ name: "storefront", productionUrl: null }) });

    expect(screen.getByText("No address yet")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows the repository and the production branch", () => {
    setup({ app: buildApp({ repository: "acme/storefront", productionBranch: "release" }) });

    expect(screen.getByText("acme/storefront")).toBeInTheDocument();
    expect(screen.getByText("release")).toBeInTheDocument();
  });

  it("shows the root directory an App is built from next to its repository", () => {
    setup({ app: buildApp({ repository: "acme/monorepo", rootDirectory: "apps/web" }) });

    expect(screen.getByText("acme/monorepo")).toBeInTheDocument();
    expect(screen.getByText("apps/web")).toBeInTheDocument();
  });

  it("shows the status, commit title and age of the latest build", () => {
    setup({
      app: buildApp({
        latestBuild: buildAppBuild({
          status: "failed",
          commitMessage: "Add a health check\n\nThe probe hits /healthz.",
          createdAt: new Date(Date.now() - THREE_HOURS_MS).toISOString()
        })
      })
    });

    expect(screen.getByText("Failed")).toHaveAttribute("data-status", "failed");
    expect(screen.getByText("Add a health check")).toBeInTheDocument();
    expect(screen.getByText("3 hours ago")).toBeInTheDocument();
  });

  it("leaves the build details out of an App that has never been built", () => {
    setup({ app: buildApp({ repository: "acme/storefront", productionBranch: "main", rootDirectory: null, latestBuild: null }) });

    expect(screen.getByRole("article")).toHaveTextContent(/acme\/storefrontmain$/);
    expect(screen.queryByText(/ago$/)).not.toBeInTheDocument();
    expect(screen.queryByText("Ready")).not.toBeInTheDocument();
  });

  function setup(input: { app: App }) {
    return render(<AppCard app={input.app} />);
  }
});
