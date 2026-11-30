import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { ORGANIZATIONS_RELEASE_ID, ORGANIZATIONS_RELEASED_AT } from "./organizationsRelease";
import type { DEPENDENCIES } from "./useWhatsNewAudience";
import { useWhatsNewAudience } from "./useWhatsNewAudience";

import { renderHook } from "@testing-library/react";

describe(useWhatsNewAudience.name, () => {
  it("offers the Organizations release to every account", () => {
    const { result } = setup({ accountCreatedAt: "2026-11-20T00:00:00Z" });

    expect(result.current.available).toEqual([ORGANIZATIONS_RELEASE_ID]);
  });

  it("announces Organizations to an account created before it shipped", () => {
    const { result } = setup({ accountCreatedAt: new Date(ORGANIZATIONS_RELEASED_AT.getTime() - 1).toISOString() });

    expect(result.current.news).toEqual([ORGANIZATIONS_RELEASE_ID]);
  });

  it("keeps Organizations from an account created the moment it shipped, which never knew Console without it", () => {
    const { result } = setup({ accountCreatedAt: ORGANIZATIONS_RELEASED_AT.toISOString() });

    expect(result.current.news).toEqual([]);
  });

  it.each([
    ["the user is still loading", undefined],
    ["the profile has no creation date", null]
  ])("names no news while %s", (_, accountCreatedAt) => {
    const { result } = setup({ accountCreatedAt });

    expect(result.current).toEqual({ available: [ORGANIZATIONS_RELEASE_ID], news: null });
  });

  it("keeps the same answer across renders, so effects that depend on it do not restart", () => {
    const { result, rerender } = setup({ accountCreatedAt: "2026-09-01T00:00:00Z" });
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
  });

  function setup(input: { accountCreatedAt: string | null | undefined }) {
    const dependencies: typeof DEPENDENCIES = {
      useUser: () =>
        mock<ReturnType<typeof DEPENDENCIES.useUser>>({
          user: input.accountCreatedAt === undefined ? undefined : { createdAt: input.accountCreatedAt }
        })
    };

    return renderHook(() => useWhatsNewAudience(dependencies));
  }
});
