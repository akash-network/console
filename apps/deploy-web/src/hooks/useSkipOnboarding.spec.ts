import type { AxiosInstance } from "axios";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "@src/hooks/useSkipOnboarding";
import { useSkipOnboarding } from "@src/hooks/useSkipOnboarding";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { ErrorHandlerService } from "@src/services/error-handler/error-handler.service";
import { setupQuery } from "../../tests/unit/query-client";

import { act } from "@testing-library/react";

describe(useSkipOnboarding.name, () => {
  it("tracks the event, persists the flag, refreshes the session, then lands on Projects", async () => {
    const { result, consoleApiHttpClient, analyticsService, checkSession, push } = setup();

    await act(async () => {
      await result.current.skip("picker");
    });

    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_skipped", { category: "onboarding", source: "picker" });
    expect(consoleApiHttpClient.post).toHaveBeenCalledWith("/v1/user/skipOnboarding");
    expect(checkSession).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith("/projects");
  });

  it("forwards the auto_deploy source to analytics", async () => {
    const { result, analyticsService } = setup();

    await act(async () => {
      await result.current.skip("auto_deploy");
    });

    expect(analyticsService.track).toHaveBeenCalledWith("onboarding_skipped", { category: "onboarding", source: "auto_deploy" });
  });

  it("reports the error and does not navigate when the session refresh fails", async () => {
    const { result, push, errorHandler } = setup({ checkSessionRejects: true });

    await act(async () => {
      await result.current.skip("picker");
    });

    expect(push).not.toHaveBeenCalled();
    expect(errorHandler.reportError).toHaveBeenCalledWith(expect.objectContaining({ tags: { category: "onboarding" } }));
  });

  it("does not navigate when the refreshed profile still lacks the skip flag", async () => {
    const { result, checkSession, push } = setup({ refreshedOnboardingSkippedAt: null });

    await act(async () => {
      await result.current.skip("picker");
    });

    expect(checkSession).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("does not navigate or refresh the session when persisting the flag fails", async () => {
    const { result, checkSession, push, errorHandler } = setup({ postRejects: true });

    await act(async () => {
      await result.current.skip("picker");
    });

    expect(checkSession).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(errorHandler.reportError).toHaveBeenCalled();
  });

  it("keeps isSkipping true until the session refresh settles", async () => {
    let resolveRefresh: (() => void) | undefined;
    const { result } = setup({ checkSession: () => new Promise<void>(resolve => (resolveRefresh = resolve)) });

    let skipPromise: Promise<void> | undefined;
    act(() => {
      skipPromise = result.current.skip("picker");
    });

    await vi.waitFor(() => expect(resolveRefresh).toBeDefined());
    expect(result.current.isSkipping).toBe(true);

    await act(async () => {
      resolveRefresh?.();
      await skipPromise;
    });

    expect(result.current.isSkipping).toBe(false);
  });

  it.each([
    { searchParams: "intent=tools", landing: "/projects?intent=tools" },
    { searchParams: "intent=app", landing: "/projects" },
    { searchParams: "intent=model", landing: "/projects" }
  ])("lands a user who skipped with '$searchParams' on $landing", async ({ searchParams, landing }) => {
    const { result, push } = setup({ searchParams });

    await act(async () => {
      await result.current.skip("picker");
    });

    expect(push).toHaveBeenCalledWith(landing);
  });

  function setup(input?: {
    searchParams?: string;
    postRejects?: boolean;
    checkSessionRejects?: boolean;
    checkSession?: () => Promise<void>;
    refreshedOnboardingSkippedAt?: string | null;
  }) {
    const consoleApiHttpClient = mock<AxiosInstance>();
    if (input?.postRejects) consoleApiHttpClient.post.mockRejectedValue(new Error("network error"));
    else consoleApiHttpClient.post.mockResolvedValue({ status: 204 } as never);

    const analyticsService = mock<AnalyticsService>();
    const errorHandler = mock<ErrorHandlerService>();

    let onboardingSkippedAt: string | null = null;
    const refreshedOnboardingSkippedAt = input?.refreshedOnboardingSkippedAt === undefined ? "2026-07-30T00:00:00Z" : input.refreshedOnboardingSkippedAt;
    const refreshProfile = () => {
      onboardingSkippedAt = refreshedOnboardingSkippedAt;
      return Promise.resolve();
    };
    const checkSession = vi.fn(input?.checkSession ?? (input?.checkSessionRejects ? () => Promise.reject(new Error("refresh failed")) : refreshProfile));
    const push = vi.fn();

    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({
        user: { onboardingSkippedAt },
        checkSession
      });
    const useRouter: typeof DEPENDENCIES.useRouter = () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push });

    const useSearchParams: typeof DEPENDENCIES.useSearchParams = () => new URLSearchParams(input?.searchParams ?? "") as ReadonlyURLSearchParams;

    const { result } = setupQuery(() => useSkipOnboarding({ useUser, useRouter, useSearchParams }), {
      services: {
        consoleApiHttpClient: () => consoleApiHttpClient,
        analyticsService: () => analyticsService,
        errorHandler: () => errorHandler
      }
    });

    return { result, consoleApiHttpClient, analyticsService, errorHandler, checkSession, push };
  }
});
