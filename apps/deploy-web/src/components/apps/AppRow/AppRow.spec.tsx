import { describe, expect, it } from "bun:test";

import type { App } from "../appBuild/appBuild";
import { AppRow } from "./AppRow";

import { render, screen, within } from "@testing-library/react";
import { buildApp, buildAppBuild } from "@tests/seeders/app";

describe(AppRow.name, () => {
  it("shows the status of the latest build", () => {
    setup({ app: buildApp({ latestBuild: buildAppBuild({ status: "building" }) }) });

    expect(screen.getByText("Building")).toHaveAttribute("data-status", "building");
    expect(screen.queryByText("Not deployed")).not.toBeInTheDocument();
  });

  it("says an App that has never been built is not deployed", () => {
    setup({ app: buildApp({ latestBuild: null }) });

    expect(screen.getByText("Not deployed")).toBeInTheDocument();
  });

  it("links the App name to the App", () => {
    setup({ app: buildApp({ id: "app-1", name: "storefront" }) });

    expect(screen.getByRole("link", { name: "storefront" })).toHaveAttribute("href", "/apps/app-1");
  });

  it("shows the repository and the commit title of the latest build", () => {
    setup({
      app: buildApp({ repository: "acme/storefront", latestBuild: buildAppBuild({ commitMessage: "Add a health check\n\nThe probe hits /healthz." }) })
    });

    const [, source] = screen.getAllByRole("cell");
    expect(within(source).getByLabelText("Git repository")).toBeInTheDocument();
    expect(within(source).getByText("acme/storefront")).toBeInTheDocument();
    expect(within(source).getByText("Add a health check")).toBeInTheDocument();
  });

  it("shows only the repository of an App that has never been built", () => {
    setup({ app: buildApp({ name: "storefront", repository: "acme/storefront", latestBuild: null }) });

    const [, source] = screen.getAllByRole("cell");
    expect(source).toHaveTextContent(/^storefrontacme\/storefront$/);
  });

  it("opens the production address in a new tab and shows it without its scheme", () => {
    setup({ app: buildApp({ productionUrl: "https://storefront.example.com" }) });

    const address = screen.getByRole("link", { name: "storefront.example.com" });
    expect(address).toHaveAttribute("href", "https://storefront.example.com");
    expect(address).toHaveAttribute("target", "_blank");
    expect(screen.queryByText("No address yet")).not.toBeInTheDocument();
  });

  it("drops a plain http scheme from the address it shows", () => {
    setup({ app: buildApp({ productionUrl: "http://storefront.example.com" }) });

    expect(screen.getByRole("link", { name: "storefront.example.com" })).toHaveAttribute("href", "http://storefront.example.com");
  });

  it("only drops a scheme that starts the address", () => {
    setup({ app: buildApp({ productionUrl: "storefront.example.com/?next=https://example.com" }) });

    expect(screen.getByRole("link", { name: "storefront.example.com/?next=https://example.com" })).toBeInTheDocument();
  });

  it("says the App has no address yet", () => {
    setup({ app: buildApp({ name: "storefront", productionUrl: null }) });

    expect(screen.getByText("No address yet")).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("shows the CPU and memory the App runs with", () => {
    setup({ app: buildApp({ cpu: 0.5, memory: "512Mi" }) });

    expect(screen.getByRole("cell", { name: "0.5 CPU · 512Mi" })).toBeInTheDocument();
  });

  function setup(input: { app: App }) {
    return render(
      <table>
        <tbody>
          <AppRow app={input.app} />
        </tbody>
      </table>
    );
  }
});
