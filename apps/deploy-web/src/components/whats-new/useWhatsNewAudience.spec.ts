import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import { SIDEKICK_RELEASE_ID, SIDEKICK_RELEASED_AT } from "./sidekickRelease";
import { TEMPLATE_SHARING_RELEASE_ID, TEMPLATE_SHARING_RELEASED_AT } from "./templateSharingRelease";
import type { DEPENDENCIES } from "./useWhatsNewAudience";
import { useWhatsNewAudience } from "./useWhatsNewAudience";

import { renderHook } from "@testing-library/react";

const BEFORE_ORGANIZATIONS = "2026-09-01T00:00:00Z";
const BETWEEN_ORGANIZATIONS_AND_SIDEKICK = "2026-11-20T00:00:00Z";
const AFTER_EVERY_RELEASE = "2026-12-05T00:00:00Z";
const AGREED = { copyVersion: "2026-10-01", processingAcceptedAt: "2026-11-02T00:00:00Z", reviewOptIn: false, updatedAt: "2026-11-02T00:00:00Z" };

type Consent = typeof AGREED | null;

describe(useWhatsNewAudience.name, () => {
  it("offers Sidekick, then Organizations, for replay", () => {
    const { result } = setup({ consent: AGREED });

    expect(result.current.available).toEqual([SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
  });

  it("offers every release for replay to an account created after they all shipped", () => {
    const { result } = setup({ accountCreatedAt: AFTER_EVERY_RELEASE, consent: null });

    expect(result.current.available).toEqual([SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
  });

  it("announces nothing to an account created after every release shipped, even one that never agreed to Sidekick's consent", () => {
    const { result } = setup({ accountCreatedAt: AFTER_EVERY_RELEASE, consent: null });

    expect(result.current.news).toEqual([]);
  });

  it("announces Sidekick to an account older than it that never agreed to its consent", () => {
    const { result } = setup({ accountCreatedAt: BETWEEN_ORGANIZATIONS_AND_SIDEKICK, consent: null });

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

  describe("when the account was created around the Sidekick release", () => {
    it("announces Sidekick to an account created just before it shipped", () => {
      const { result } = setup({ accountCreatedAt: new Date(SIDEKICK_RELEASED_AT.getTime() - 1).toISOString(), consent: null });

      expect(result.current.news).toEqual([SIDEKICK_RELEASE_ID]);
    });

    it("keeps Sidekick from an account created the moment it shipped, which never knew Console without it", () => {
      const { result } = setup({ accountCreatedAt: SIDEKICK_RELEASED_AT.toISOString(), consent: null });

      expect(result.current.news).toEqual([]);
    });
  });

  describe("when template_marketplace is on", () => {
    it("offers Template Sharing first for replay", () => {
      const { result } = setup({ consent: AGREED, hasTemplateSharing: true });

      expect(result.current.available).toEqual([TEMPLATE_SHARING_RELEASE_ID, SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
    });

    it("announces Template Sharing ahead of the older releases", () => {
      const { result } = setup({ accountCreatedAt: BEFORE_ORGANIZATIONS, consent: null, hasTemplateSharing: true });

      expect(result.current.news).toEqual([TEMPLATE_SHARING_RELEASE_ID, SIDEKICK_RELEASE_ID, ORGANIZATIONS_RELEASE_ID]);
    });

    it("announces Template Sharing to an account created just before it shipped", () => {
      const { result } = setup({
        accountCreatedAt: new Date(TEMPLATE_SHARING_RELEASED_AT.getTime() - 1).toISOString(),
        consent: null,
        hasTemplateSharing: true
      });

      expect(result.current.news).toEqual([TEMPLATE_SHARING_RELEASE_ID]);
    });

    it("keeps Template Sharing from an account created the moment it shipped", () => {
      const { result } = setup({ accountCreatedAt: TEMPLATE_SHARING_RELEASED_AT.toISOString(), consent: null, hasTemplateSharing: true });

      expect(result.current.news).toEqual([]);
    });

    it("asks for the template_marketplace flag", () => {
      const { useFlag } = setup({ consent: null, hasTemplateSharing: true });

      expect(useFlag).toHaveBeenCalledWith("template_marketplace");
    });
  });

  it("neither offers nor announces Template Sharing while template_marketplace is off", () => {
    const { result } = setup({ accountCreatedAt: BEFORE_ORGANIZATIONS, consent: null, hasTemplateSharing: false });

    expect(result.current.available).not.toContain(TEMPLATE_SHARING_RELEASE_ID);
    expect(result.current.news).not.toContain(TEMPLATE_SHARING_RELEASE_ID);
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
    isSignedIn?: boolean;
    hasTemplateSharing?: boolean;
  }) {
    const accountCreatedAt = "accountCreatedAt" in input ? input.accountCreatedAt : BEFORE_ORGANIZATIONS;
    const user = accountCreatedAt === undefined ? undefined : { userId: input.isSignedIn === false ? undefined : "user-1", createdAt: accountCreatedAt };
    const privacy = mock<ReturnType<typeof DEPENDENCIES.useAssistantPrivacyQuery>>({
      data: input.consent === undefined ? undefined : { consent: input.consent, storedConversationCount: 0 },
      isError: !!input.hasConsentFailed
    });
    const useAssistantPrivacyQuery = vi.fn<typeof DEPENDENCIES.useAssistantPrivacyQuery>(() => privacy);
    const useFlag = vi.fn<typeof DEPENDENCIES.useFlag>(() => !!input.hasTemplateSharing);
    const dependencies: typeof DEPENDENCIES = {
      useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user }),
      useAssistantPrivacyQuery,
      useFlag
    };

    const { result, rerender } = renderHook(() => useWhatsNewAudience(dependencies));

    return { result, rerender, useAssistantPrivacyQuery, useFlag };
  }
});
