import type { ReactNode } from "react";
import { describe, expect, it, vi } from "bun:test";

import type { DEPENDENCIES } from "./OnboardingHeader";
import { OnboardingHeader } from "./OnboardingHeader";

import { render, screen } from "@testing-library/react";

describe(OnboardingHeader.name, () => {
  it("reduces the account menu to its minimal variant", () => {
    const { AccountMenu } = setup({});

    expect(AccountMenu.mock.calls.at(-1)![0]?.minimal).toBe(true);
  });

  it("renders the actions it is given", () => {
    setup({ children: <button>Hackathon? click here</button> });

    expect(screen.getByText("Hackathon? click here")).toBeInTheDocument();
  });

  it("lets a member of an organization switch into it without offering to create one", () => {
    const { OrganizationSwitcher } = setup({});

    expect(screen.getByRole("button", { name: "Switch organization" })).toBeInTheDocument();
    expect(OrganizationSwitcher.mock.calls.at(-1)![0]).toEqual({});
  });

  it("shows the trial refused banner above the header to an account whose trial was refused", () => {
    setup({ hasTrialRefusedBanner: true });

    const banner = screen.getByText("TrialRefusedBanner");
    expect(banner.compareDocumentPosition(screen.getByRole("banner"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows no trial refused banner to an account with a normal trial", () => {
    setup({});

    expect(screen.queryByText("TrialRefusedBanner")).not.toBeInTheDocument();
  });

  function setup(input: { children?: ReactNode; hasTrialRefusedBanner?: boolean }) {
    const AccountMenu = vi.fn<typeof DEPENDENCIES.AccountMenu>(() => <div data-testid="account-menu" />);
    const OrganizationSwitcher = vi.fn<typeof DEPENDENCIES.OrganizationSwitcher>(() => <button type="button">Switch organization</button>);
    const TrialRefusedBanner: typeof DEPENDENCIES.TrialRefusedBanner = () => <div>TrialRefusedBanner</div>;
    const useHasTrialRefusedBanner: typeof DEPENDENCIES.useHasTrialRefusedBanner = () => !!input.hasTrialRefusedBanner;

    render(
      <OnboardingHeader dependencies={{ AccountMenu, OrganizationSwitcher, TrialRefusedBanner, useHasTrialRefusedBanner }}>{input.children}</OnboardingHeader>
    );

    return { AccountMenu, OrganizationSwitcher };
  }
});
