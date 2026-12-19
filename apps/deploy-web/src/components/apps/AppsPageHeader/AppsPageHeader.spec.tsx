import type { ReactNode } from "react";
import { describe, expect, it } from "bun:test";

import { AppsPageHeader } from "./AppsPageHeader";

import { render, screen, within } from "@testing-library/react";

describe(AppsPageHeader.name, () => {
  it("leads the breadcrumb with a link to the deployments and ends it with the page title", () => {
    setup({ title: "storefront" });

    const items = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("listitem");
    expect(items.map(item => item.textContent)).toEqual(["Deployments", "storefront"]);
    expect(within(items[0]).getByRole("link", { name: "Deployments" })).toHaveAttribute("href", "/deployments");
    expect(items[1]).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1, name: "storefront" })).toBeInTheDocument();
  });

  it("leads the breadcrumb with the root it is given instead of the deployments", () => {
    setup({ title: "Deploy a Git repository", root: { label: "New deployment", href: "/new-deployment?projectId=project-1" } });

    const breadcrumb = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(breadcrumb.getAllByRole("listitem").map(item => item.textContent)).toEqual(["New deployment", "Deploy a Git repository"]);
    expect(breadcrumb.getByRole("link", { name: "New deployment" })).toHaveAttribute("href", "/new-deployment?projectId=project-1");
    expect(breadcrumb.queryByRole("link", { name: "Deployments" })).not.toBeInTheDocument();
  });

  it("puts the crumbs between the root and the title, linking the ones that have an address", () => {
    setup({
      title: "Add a health check",
      crumbs: [{ label: "storefront", href: "/apps/app-1" }, { label: "Builds" }]
    });

    const breadcrumb = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(breadcrumb.getAllByRole("listitem").map(item => item.textContent)).toEqual(["Deployments", "storefront", "Builds", "Add a health check"]);
    expect(breadcrumb.getByRole("link", { name: "storefront" })).toHaveAttribute("href", "/apps/app-1");
    expect(breadcrumb.getByText("Builds")).toBeInTheDocument();
    expect(breadcrumb.queryByRole("link", { name: "Builds" })).not.toBeInTheDocument();
    expect(breadcrumb.getAllByRole("link")).toHaveLength(2);
  });

  it("shows the meta next to the title and the actions", () => {
    setup({ title: "storefront", meta: <span>Ready</span>, actions: <button type="button">Redeploy</button> });

    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Redeploy" })).toBeInTheDocument();
  });

  it("lays the actions out in a row", () => {
    setup({ title: "storefront", actions: <button type="button">Redeploy</button> });

    expect(screen.getByRole("button", { name: "Redeploy" }).parentElement).toHaveClass("flex", "flex-wrap", "items-center", "gap-2");
  });

  function setup(input: {
    title: string;
    root?: { label: string; href?: string };
    crumbs?: { label: string; href?: string }[];
    meta?: ReactNode;
    actions?: ReactNode;
  }) {
    return render(<AppsPageHeader title={input.title} root={input.root} crumbs={input.crumbs} meta={input.meta} actions={input.actions} />);
  }
});
