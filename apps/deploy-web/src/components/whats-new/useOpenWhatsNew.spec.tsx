import type { ReactNode } from "react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { seenWhatsNewReleasesAtom, shownWhatsNewReleaseAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import { ORGANIZATIONS_RELEASE_ID } from "./organizationsRelease";
import type { WhatsNewReleaseId } from "./releases";
import type { DEPENDENCIES } from "./useOpenWhatsNew";
import { useOpenWhatsNew } from "./useOpenWhatsNew";

import { act, renderHook } from "@testing-library/react";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(useOpenWhatsNew.name, () => {
  it("opens the announcement of the release it is given", () => {
    const { result, store } = setup();

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    expect(store.get(whatsNewViewAtom)).toBe("announcement");
    expect(store.get(shownWhatsNewReleaseAtom)).toBe(ORGANIZATIONS_RELEASE_ID);
  });

  it("replays the newest release this account can see when none is given", () => {
    const { result, store } = setup();

    act(() => result.current("account_menu"));

    expect(store.get(shownWhatsNewReleaseAtom)).toBe(ORGANIZATIONS_RELEASE_ID);
  });

  it("opens nothing when this account can see no release", () => {
    const { result, store, analyticsService } = setup({ available: [] });

    act(() => result.current("account_menu"));

    expect(store.get(whatsNewViewAtom)).toBeNull();
    expect(store.get(shownWhatsNewReleaseAtom)).toBeNull();
    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  it("remembers the release as seen in this browser", () => {
    const { result, store } = setup({ seenReleases: ["older-release"] });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    expect(store.get(seenWhatsNewReleasesAtom)).toEqual(["older-release", ORGANIZATIONS_RELEASE_ID]);
    expect(JSON.parse(localStorage.getItem("console.whatsNew.seen") ?? "[]")).toEqual(["older-release", ORGANIZATIONS_RELEASE_ID]);
  });

  it("does not record a replayed release twice", () => {
    const { result, store } = setup({ seenReleases: [ORGANIZATIONS_RELEASE_ID] });

    act(() => result.current("account_menu"));

    expect(store.get(seenWhatsNewReleasesAtom)).toEqual([ORGANIZATIONS_RELEASE_ID]);
  });

  it("tracks which release opened and what opened it", () => {
    const { result, analyticsService } = setup();

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    expect(analyticsService.track).toHaveBeenCalledWith("whats_new_opened", { category: "user", release: ORGANIZATIONS_RELEASE_ID, trigger: "first_visit" });
  });

  function setup(input: { seenReleases?: string[]; available?: WhatsNewReleaseId[] } = {}) {
    localStorage.removeItem("console.whatsNew.seen");
    const store = createStore();
    store.set(seenWhatsNewReleasesAtom, input.seenReleases ?? []);
    const analyticsService = mock<AnalyticsService>();
    const audience = { available: input.available ?? [ORGANIZATIONS_RELEASE_ID], news: null };
    const dependencies: typeof DEPENDENCIES = { useWhatsNewAudience: () => audience };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <JotaiProvider store={store}>
        <TestContainerProvider services={{ analyticsService: () => analyticsService }}>{children}</TestContainerProvider>
      </JotaiProvider>
    );

    const { result } = renderHook(() => useOpenWhatsNew(dependencies), { wrapper });

    return { result, store, analyticsService };
  }
});
