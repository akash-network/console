import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { UrlService } from "@src/utils/urlUtils";
import { type DEPENDENCIES, FundingBanner } from "./FundingBanner";

import { fireEvent, render, screen } from "@testing-library/react";

describe(FundingBanner.name, () => {
  describe("when the trial user has deployed and can still deploy", () => {
    it("offers the first-purchase bonus", () => {
      setup({ hasDeployed: true });

      expect(screen.getByRole("button")).toHaveTextContent("Get $100");
      expect(screen.queryByText("Your free trial credit is used up")).not.toBeInTheDocument();
      expect(screen.queryByText("Your first deployment is free")).not.toBeInTheDocument();
    });

    it("opens the app-wide Add Credits sheet on the purchase tab on click, recorded as opened from the funding banner", () => {
      const { openAddCredits, analyticsService, push } = setup({ hasDeployed: true });

      fireEvent.click(screen.getByRole("button"));

      expect(openAddCredits).toHaveBeenCalledWith({
        initialTab: "purchase",
        description: expect.stringContaining("You're on the free plan"),
        context: "funding_banner"
      });
      expect(analyticsService.track).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
    });
  });

  describe("when the trial user has not deployed yet and can still deploy", () => {
    it("offers a one-click first deployment on trial credit instead of a purchase", () => {
      setup({ hasDeployed: false });

      expect(screen.getByRole("button")).toHaveTextContent("Your first deployment is free");
      expect(screen.getByRole("button")).toHaveTextContent("Launch Hello world in one click. It runs on your trial credit.");
      expect(screen.queryByText("Get $100")).not.toBeInTheDocument();
    });

    it("starts the quick-pick deployment on click, counted apart from Add Credits opens", () => {
      const { openAddCredits, analyticsService, markAutoDeployStart, push } = setup({ hasDeployed: false });

      fireEvent.click(screen.getByRole("button"));

      expect(analyticsService.track).toHaveBeenCalledWith("funding_banner_deploy_click", { category: "onboarding", option: "hello-world" });
      expect(markAutoDeployStart).toHaveBeenCalledWith("hello-world");
      expect(push).toHaveBeenCalledWith(UrlService.configureDeployment({ templateId: "hello-world", sdlStrategy: "default", bidStrategy: "auto" }));
      expect(openAddCredits).not.toHaveBeenCalled();
    });

    it("offers the deployment before the current path is known", () => {
      setup({ hasDeployed: false, pathname: null });

      expect(screen.getByRole("button")).toHaveTextContent("Launch Hello world in one click");
    });

    it.each(["/new-deployment", "/new-deployment/configure", "/new-deployment/configure/123"])(
      "says the first deployment is free without offering another one on %s",
      pathname => {
        setup({ hasDeployed: false, pathname });

        expect(screen.getByText("Your first deployment is free")).toBeInTheDocument();
        expect(screen.getByText(/It runs on your trial credit\./)).toBeInTheDocument();
        expect(screen.queryByText(/Launch/)).not.toBeInTheDocument();
        expect(screen.queryByRole("button")).not.toBeInTheDocument();
      }
    );

    it("says the first deployment is free without an action when no quick pick fits the trial", () => {
      setup({ hasDeployed: false, quickPicks: [] });

      expect(screen.getByText("Your first deployment is free")).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });
  });

  it("renders nothing while it is still unknown whether the user has deployed", () => {
    const { container } = setup({ hasDeployed: undefined, isLoadingLeaseExistence: true });

    expect(container).toBeEmptyDOMElement();
  });

  it("keeps the first-purchase bonus when the deployment lookup settles without an answer", () => {
    setup({ hasDeployed: undefined, isLoadingLeaseExistence: false });

    expect(screen.getByRole("button")).toHaveTextContent("Get $100");
  });

  it("looks up deployments only for a wallet with an address and keeps a settled answer on mount", () => {
    const { useLeaseExistenceQuery } = setup({ hasDeployed: true, wallet: { address: "akash1abc", hasWallet: true } });
    setup({ hasDeployed: true, wallet: { address: "akash1def", hasWallet: false }, useLeaseExistenceQuery });
    setup({ hasDeployed: true, wallet: { address: "", hasWallet: true }, useLeaseExistenceQuery });

    expect(useLeaseExistenceQuery.mock.calls).toEqual([
      ["akash1abc", { enabled: true, refetchOnMount: false }],
      ["akash1def", { enabled: false, refetchOnMount: false }],
      ["", { enabled: false, refetchOnMount: false }]
    ]);
  });

  describe("when the trial has no credit left to deploy with", () => {
    it.each([
      { case: "has deployed", hasDeployed: true, isLoadingLeaseExistence: false },
      { case: "has not deployed yet", hasDeployed: false, isLoadingLeaseExistence: false },
      { case: "is still being looked up", hasDeployed: undefined, isLoadingLeaseExistence: true }
    ])("says the free trial credit is used up and that adding credits keeps the user deploying when the user $case", lookup => {
      setup({ isOutOfDeployCredit: true, ...lookup });

      expect(screen.getByRole("button")).toHaveTextContent("Your free trial credit is used up");
      expect(screen.getByRole("button")).toHaveTextContent("Add credits to keep deploying");
      expect(screen.getByRole("button")).toHaveClass("bg-warning");
      expect(screen.queryByText("Get $100")).not.toBeInTheDocument();
      expect(screen.queryByText("Your first deployment is free")).not.toBeInTheDocument();
    });

    it("opens the Add Credits sheet on the purchase tab on click, recorded as opened from the used-up banner", () => {
      const { openAddCredits } = setup({ isOutOfDeployCredit: true, hasDeployed: false });

      fireEvent.click(screen.getByRole("button"));

      expect(openAddCredits).toHaveBeenCalledWith({
        initialTab: "purchase",
        description: expect.stringContaining("Your free trial credit is used up"),
        context: "funding_banner_trial_credit_used_up"
      });
    });
  });

  describe("when the trial credit is held by the user's own open deployments", () => {
    it("says how much is held and that it comes back, without calling it used up or asking for a purchase", () => {
      setup({ isOutOfDeployCredit: true, heldTrialCreditUsd: 0.98, hasDeployed: true });

      expect(screen.getByText("$0.98 of your free trial credit is held by your open deployments")).toBeInTheDocument();
      expect(screen.getByText(/What they don't spend comes back when you close them\./)).toBeInTheDocument();
      expect(screen.queryByText("Your free trial credit is used up")).not.toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    });

    it("keeps the first-purchase bonus while the credit left still covers another deployment", () => {
      setup({ isOutOfDeployCredit: false, heldTrialCreditUsd: 0.5, hasDeployed: true });

      expect(screen.getByRole("button")).toHaveTextContent("Get $100");
      expect(screen.queryByText(/is held by your open deployments/)).not.toBeInTheDocument();
    });
  });

  function setup(input: {
    hasDeployed: boolean | undefined;
    isLoadingLeaseExistence?: boolean;
    isOutOfDeployCredit?: boolean;
    heldTrialCreditUsd?: number;
    pathname?: string | null;
    quickPicks?: { templateId: string; label: string }[];
    wallet?: { address: string; hasWallet: boolean };
    useLeaseExistenceQuery?: ReturnType<typeof vi.fn<typeof DEPENDENCIES.useLeaseExistenceQuery>>;
  }) {
    const openAddCredits = vi.fn();
    const markAutoDeployStart = vi.fn();
    const push = vi.fn();
    const analyticsService = mock<AnalyticsService>();
    const useLeaseExistenceQuery =
      input.useLeaseExistenceQuery ??
      vi.fn<typeof DEPENDENCIES.useLeaseExistenceQuery>(() =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useLeaseExistenceQuery>>(), {
          data: input.hasDeployed,
          isLoading: input.isLoadingLeaseExistence ?? false
        })
      );
    const dependencies: typeof DEPENDENCIES = {
      useAddCredits: () => openAddCredits,
      useIsOutOfDeployCredit: () => input.isOutOfDeployCredit ?? false,
      useHeldTrialCredit: () => input.heldTrialCreditUsd,
      useWallet: () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>(input.wallet ?? { address: "akash1abc", hasWallet: true }),
      useLeaseExistenceQuery,
      usePathname: () => ("pathname" in input ? input.pathname : "/projects") as ReturnType<typeof DEPENDENCIES.usePathname>,
      useRouter: () => mock<AppRouterInstance>({ push }),
      useMarkAutoDeployStart: () => markAutoDeployStart,
      useGetStartedQuickPicks: () =>
        input.quickPicks ?? [
          { templateId: "hello-world", label: "Hello world" },
          { templateId: "akash-network-awesome-akash-Space-Agent", label: "Space Agent" }
        ],
      useServices: () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ urlService: UrlService, analyticsService })
    };

    const { container } = render(<FundingBanner dependencies={dependencies} />);

    return { container, openAddCredits, markAutoDeployStart, push, analyticsService, useLeaseExistenceQuery };
  }
});
