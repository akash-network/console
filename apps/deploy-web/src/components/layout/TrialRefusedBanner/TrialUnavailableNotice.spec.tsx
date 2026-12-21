import { mock } from "@akashnetwork/dev-config/test/mock";
import { afterEach, describe, expect, it, vi } from "bun:test";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { type DEPENDENCIES, TrialUnavailableNotice } from "./TrialUnavailableNotice";

import { fireEvent, render, screen } from "@testing-library/react";

const NOTICE_SHOWN_STORAGE_KEY = "trial_unavailable_notice_shown";

describe(TrialUnavailableNotice.name, () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("says the free trial is unavailable without saying why", () => {
    const { container } = setup();

    expect(container).toHaveTextContent(
      "A free trial isn't available for this account. Add credits to deploy, or contact support if you think this is a mistake."
    );
  });

  it("links to support", () => {
    setup();

    expect(screen.getByRole("link", { name: "contact support" })).toHaveAttribute("href", "mailto:support@akash.network");
  });

  it("opens the Add Credits sheet on the purchase tab, recorded as opened from the notice", () => {
    const { openAddCredits } = setup();

    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openAddCredits).toHaveBeenCalledTimes(1);
    expect(openAddCredits).toHaveBeenCalledWith({
      initialTab: "purchase",
      description: "A free trial isn't available for this account. Add credits to start deploying.",
      context: "trial_unavailable_notice"
    });
  });

  it("records that the notice was shown", () => {
    const { analyticsService } = setup();

    expect(analyticsService.track).toHaveBeenCalledTimes(1);
    expect(analyticsService.track).toHaveBeenCalledWith("trial_unavailable_notice_shown", { category: "billing" });
    expect(window.sessionStorage.getItem(NOTICE_SHOWN_STORAGE_KEY)).toBe("1");
  });

  it("records it once per session, however many places and pages show the notice", () => {
    const first = setup();
    const second = setup();
    first.rerender();

    expect(first.analyticsService.track).toHaveBeenCalledTimes(1);
    expect(second.analyticsService.track).not.toHaveBeenCalled();
  });

  it("records it again in a new session", () => {
    setup();
    window.sessionStorage.clear();

    const { analyticsService } = setup();

    expect(analyticsService.track).toHaveBeenCalledTimes(1);
  });

  it("still records it when the browser refuses session storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("The operation is insecure.");
    });

    const { analyticsService } = setup();

    expect(analyticsService.track).toHaveBeenCalledWith("trial_unavailable_notice_shown", { category: "billing" });
  });

  function setup() {
    const openAddCredits = vi.fn();
    const analyticsService = mock<AnalyticsService>();
    const useAddCredits: typeof DEPENDENCIES.useAddCredits = () => openAddCredits;
    const services = mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService });
    const useServices: typeof DEPENDENCIES.useServices = () => services;
    const notice = <TrialUnavailableNotice dependencies={{ useAddCredits, useServices }} />;

    const { container, rerender } = render(notice);

    return { container, openAddCredits, analyticsService, rerender: () => rerender(notice) };
  }
});
