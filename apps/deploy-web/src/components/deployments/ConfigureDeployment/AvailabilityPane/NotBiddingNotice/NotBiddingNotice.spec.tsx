import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { DEPENDENCIES } from "./NotBiddingNotice";
import { NotBiddingNotice } from "./NotBiddingNotice";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(NotBiddingNotice.name, () => {
  it("says bids are unlikely and offers to request compute when no listed provider is bidding", async () => {
    const { onRequestCompute } = setup({ notBiddingCount: 3, providerCount: 3 });

    const notice = screen.getByRole("region", { name: "Bids are unlikely" });
    expect(notice).toHaveTextContent("None of the 3 providers bid on recent deployments of this GPU. You can still request bids, or tell us what you need.");
    await userEvent.click(within(notice).getByRole("button", { name: "Request compute" }));
    expect(onRequestCompute).toHaveBeenCalled();
  });

  it("points at a model that is getting bids and switches to it, still offering to request compute, when no listed provider is bidding", async () => {
    const { onRequestCompute, onSwitch } = setup({ notBiddingCount: 1, providerCount: 1, biddingAlternative: { label: "RTX 4090", biddingProviderCount: 3 } });

    const notice = screen.getByRole("region", { name: "Bids are unlikely" });
    expect(notice).toHaveTextContent(
      "The only provider hasn't bid on recent deployments of this GPU. 3 providers can host this configuration on RTX 4090. You can still request bids, or tell us what you need."
    );
    await userEvent.click(within(notice).getByRole("button", { name: "Switch to RTX 4090" }));
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onRequestCompute).not.toHaveBeenCalled();
    expect(within(notice).getByRole("button", { name: "Request compute" })).toBeInTheDocument();
  });

  it("offers no other model when none is known to be getting bids", () => {
    setup({ notBiddingCount: 3, providerCount: 3 });

    expect(screen.queryByRole("button", { name: /Switch to/ })).not.toBeInTheDocument();
  });

  it("offers no other model while some of the listed providers are still bidding", () => {
    setup({ notBiddingCount: 2, providerCount: 4, biddingAlternative: { label: "RTX 4090", biddingProviderCount: 3 } });

    expect(screen.getByRole("status")).toHaveTextContent("2 of 4 providers haven't bid on recent deployments of this GPU.");
    expect(screen.queryByRole("button", { name: /Switch to/ })).not.toBeInTheDocument();
  });

  it("says how many of the listed providers are not bidding when only some are not", () => {
    setup({ notBiddingCount: 2, providerCount: 4 });

    expect(screen.getByRole("status")).toHaveTextContent("2 of 4 providers haven't bid on recent deployments of this GPU.");
    expect(screen.queryByRole("region", { name: "Bids are unlikely" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Request compute" })).not.toBeInTheDocument();
  });

  it("records that the warning was shown and how severe it was", () => {
    const { analyticsService } = setup({ notBiddingCount: 3, providerCount: 3 });

    expect(analyticsService.track).toHaveBeenCalledWith("configure_not_bidding_warning_shown", {
      category: "deployments",
      bidsUnlikely: true,
      notBiddingProviderCount: 3,
      screenedProviderCount: 3
    });
  });

  it("records the warning again only when its severity changes", () => {
    const { analyticsService, rerenderWith } = setup({ notBiddingCount: 1, providerCount: 4 });

    rerenderWith({ notBiddingCount: 2, providerCount: 4 });
    rerenderWith({ notBiddingCount: 4, providerCount: 4 });

    expect(vi.mocked(analyticsService.track).mock.calls).toEqual([
      ["configure_not_bidding_warning_shown", { category: "deployments", bidsUnlikely: false, notBiddingProviderCount: 1, screenedProviderCount: 4 }],
      ["configure_not_bidding_warning_shown", { category: "deployments", bidsUnlikely: true, notBiddingProviderCount: 4, screenedProviderCount: 4 }]
    ]);
  });

  function setup(input: { notBiddingCount: number; providerCount: number; biddingAlternative?: { label: string; biddingProviderCount: number } }) {
    const onRequestCompute = vi.fn();
    const onSwitch = vi.fn();
    const analyticsService = mock<AnalyticsService>();
    const dependencies: typeof DEPENDENCIES = {
      useServices: () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService })
    };
    const renderNotice = ({ biddingAlternative, ...counts }: typeof input) => (
      <NotBiddingNotice
        {...counts}
        biddingAlternative={biddingAlternative && { ...biddingAlternative, onSwitch }}
        onRequestCompute={onRequestCompute}
        dependencies={dependencies}
      />
    );
    const { rerender } = render(renderNotice(input));

    return { onRequestCompute, onSwitch, analyticsService, rerenderWith: (counts: typeof input) => rerender(renderNotice(counts)) };
  }
});
