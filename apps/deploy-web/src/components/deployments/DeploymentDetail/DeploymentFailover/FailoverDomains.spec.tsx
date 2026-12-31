import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OrganizationOutput } from "@src/types/organization";
import type { DEPENDENCIES } from "./FailoverDomains";
import { FailoverDomains } from "./FailoverDomains";

import { render, screen } from "@testing-library/react";

describe(FailoverDomains.name, () => {
  it("says of each domain who updates its DNS", () => {
    setup({ updated: ["a.example.com"], left: ["b.example.org"] });

    expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "a.example.comConsole updates the CNAME",
      "b.example.orgYou update the DNS"
    ]);
  });

  it.each([
    { type: "team" as const, href: "/organization" },
    { type: "personal" as const, href: "/user/settings" }
  ])("links to where a $type organization connects Cloudflare", ({ type, href }) => {
    setup({ left: ["b.example.org"], organization: { type, role: "owner" } });

    expect(screen.getByRole("link", { name: "Connect Cloudflare" })).toHaveAttribute("href", href);
  });

  it.each([
    { because: "Console updates every domain", input: { updated: ["a.example.com"] } },
    { because: "the member can't connect it", input: { left: ["b.example.org"], organization: { type: "team" as const, role: "member" as const } } },
    { because: "the organization isn't known yet", input: { left: ["b.example.org"], organization: null } }
  ])("doesn't suggest Cloudflare when $because", ({ input }) => {
    setup(input);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  function setup(input: { updated?: string[]; left?: string[]; organization?: Pick<OrganizationOutput, "type" | "role"> | null }) {
    const organization = input.organization === undefined ? { type: "team" as const, role: "owner" as const } : input.organization;
    const dependencies: typeof DEPENDENCIES = {
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization: organization ? mock<OrganizationOutput>(organization) : undefined })
    };
    const domains = [
      ...(input.updated ?? []).map(domain => ({ domain, isUpdatedByConsole: true })),
      ...(input.left ?? []).map(domain => ({ domain, isUpdatedByConsole: false }))
    ];

    render(<FailoverDomains domains={domains} dependencies={dependencies} />);
  }
});
