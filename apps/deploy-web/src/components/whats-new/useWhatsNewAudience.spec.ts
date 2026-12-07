import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import { SIDEKICK_RELEASE_ID } from "./sidekickRelease";
import type { DEPENDENCIES } from "./useWhatsNewAudience";
import { useWhatsNewAudience } from "./useWhatsNewAudience";

import { renderHook } from "@testing-library/react";

const BEFORE_ORGANIZATIONS = "2026-09-01T00:00:00Z";
const AFTER_ORGANIZATIONS = "2026-11-20T00:00:00Z";
const AGREED = { copyVersion: "2026-10-01", processingAcceptedAt: "2026-11-02T00:00:00Z", reviewOptIn: false, updatedAt: "2026-11-02T00:00:00Z" };

type Consent = typeof AGREED | null;

describe(useWhatsNewAudience.name, () => {
  describe("when Sidekick is on", () => {
    it("offers Sidekick, then Organizations, for replay", () => {
      const { result } = setup({ consent: AGREED });

      expect(result.current.available).toEqual([SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
    });

    it("announces Sidekick to someone who never agreed to its consent", () => {
      const { result } = setup({ accountCreatedAt: AFTER_ORGANIZATIONS, consent: null });

      expect(result.current.news).toEqual([SIDEKICK_RELEASE_ID]);
    });

    it("announces both releases to an older account that never used Sidekick", () => {
      const { result } = setup({ accountCreatedAt: BEFORE_ORGANIZATIONS, consent: null });

      expect(result.current.news).toEqual([SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
    });

    it("keeps Sidekick from someone who agreed to any version of its consent, since they have used it", () => {
      const { result } = setup({ accountCreatedAt: BEFORE_ORGANIZATIONS, consent: { ...AGREED, copyVersion: "2025-01-01" } });

      expect(result.current.news).toEqual([ORGANIZATIONS_RELEASE_ID]);
    });

    it("names no news while the consent is loading, so Organizations does not jump ahead of Sidekick", () => {
      const { result } = setup({ consent: undefined });

      expect(result.current.news).toBeNull();
    });

    it("skips Sidekick when its consent fails to load, rather than holding back the other releases", () => {
      const { result } = setup({ accountCreatedAt: BEFORE_ORGANIZATIONS, consent: undefined, hasConsentFailed: true });

      expect(result.current.news).toEqual([ORGANIZATIONS_RELEASE_ID]);
    });

    it("loads the consent only for a signed-in user", () => {
      const { useAssistantPrivacyQuery } = setup({ consent: null });

      expect(useAssistantPrivacyQuery).toHaveBeenCalledWith({ enabled: true });
    });

    it("does not load the consent for a visitor who is not signed in", () => {
      const { useAssistantPrivacyQuery } = setup({ consent: null, isSignedIn: false });

      expect(useAssistantPrivacyQuery).toHaveBeenCalledWith({ enabled: false });
    });
  });

  describe("when Sidekick is off", () => {
    it("offers only Organizations and never loads the consent", () => {
      const { result, useAssistantPrivacyQuery } = setup({ hasSidekick: false, accountCreatedAt: BEFORE_ORGANIZATIONS, consent: undefined });

      expect(result.current).toEqual({ available: [ORGANIZATIONS_RELEASE_ID], news: [ORGANIZATIONS_RELEASE_ID] });
      expect(useAssistantPrivacyQuery).toHaveBeenCalledWith({ enabled: false });
    });
  });

  describe("when the account was created around the Organizations release", () => {
    it("announces Organizations to an account created just before it shipped", () => {
      const { result } = setup({ accountCreatedAt: new Date(ORGANIZATIONS_RELEASED_AT.getTime() - 1).toISOString(), consent: AGREED });

      expect(result.current.news).toEqual([ORGANIZATIONS_RELEASE_ID]);
    });

    it("keeps Organizations from an account created the moment it shipped, which never knew Console without it", () => {
      const { result } = setup({ accountCreatedAt: ORGANIZATIONS_RELEASED_AT.toISOString(), consent: AGREED });

      expect(result.current.news).toEqual([]);
    });

    it.each([
      ["the user is still loading", undefined],
      ["the profile has no creation date", null]
    ])("names no news while %s", (_, accountCreatedAt) => {
      const { result } = setup({ accountCreatedAt, consent: null });

      expect(result.current.news).toBeNull();
    });
  });

  it("keeps the same answer across renders, so effects that depend on it do not restart", () => {
    const { result, rerender } = setup({ consent: null });
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
  });

  function setup(input: {
    accountCreatedAt?: string | null;
    consent: Consent | undefined;
    hasConsentFailed?: boolean;
    hasSidekick?: boolean;
    isSignedIn?: boolean;
  }) {
    const accountCreatedAt = "accountCreatedAt" in input ? input.accountCreatedAt : BEFORE_ORGANIZATIONS;
    const user = accountCreatedAt === undefined ? undefined : { userId: input.isSignedIn === false ? undefined : "user-1", createdAt: accountCreatedAt };
    const privacy = mock<ReturnType<typeof DEPENDENCIES.useAssistantPrivacyQuery>>({
      data: input.consent === undefined ? undefined : { consent: input.consent, storedConversationCount: 0 },
      isError: !!input.hasConsentFailed
    });
    const useAssistantPrivacyQuery = vi.fn<typeof DEPENDENCIES.useAssistantPrivacyQuery>(() => privacy);
    const dependencies: typeof DEPENDENCIES = {
      useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user }),
      useFlag: flag => flag === "user_feedback_loop" && input.hasSidekick !== false,
      useAssistantPrivacyQuery
    };

    const { result, rerender } = renderHook(() => useWhatsNewAudience(dependencies));

    return { result, rerender, useAssistantPrivacyQuery };
  }
});
