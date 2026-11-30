import type { ReactNode } from "react";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { createStore, Provider as JotaiProvider } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { createApiSdk } from "@src/services/api-sdk/createApiSdk";
import { seenWhatsNewReleasesAtom, shownWhatsNewReleaseAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import { ORGANIZATIONS_RELEASE_ID } from "./organizationsRelease";
import type { WhatsNewReleaseId } from "./releases";
import type { DEPENDENCIES } from "./useOpenWhatsNew";
import { useOpenWhatsNew } from "./useOpenWhatsNew";

import { act, renderHook, waitFor } from "@testing-library/react";
import { buildUser } from "@tests/seeders/user";
import { jsonResponse } from "@tests/unit/jsonResponse";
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

  it("records on the account the releases newly seen in this browser", async () => {
    const { result, accountWrites } = setup({ seenReleases: ["older-release"] });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    await waitFor(() => expect(accountWrites()).toEqual([{ releaseIds: [ORGANIZATIONS_RELEASE_ID] }]));
  });

  it("records a release on the account once when it is opened again", async () => {
    const { result, accountWrites } = setup();

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));
    await waitFor(() => expect(accountWrites()).toHaveLength(1));
    act(() => result.current("account_menu"));
    await act(() => Promise.resolve());

    expect(accountWrites()).toHaveLength(1);
  });

  it("does not record on the account a release this browser has already seen", async () => {
    const { result, accountWrites } = setup({ seenReleases: [ORGANIZATIONS_RELEASE_ID] });

    act(() => result.current("account_menu"));
    await act(() => Promise.resolve());

    expect(accountWrites()).toEqual([]);
  });

  it("keeps the release in this browser only when no user is signed in", async () => {
    const { result, store, accountWrites } = setup({ isSignedIn: false });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));
    await act(() => Promise.resolve());

    expect(store.get(seenWhatsNewReleasesAtom)).toEqual([ORGANIZATIONS_RELEASE_ID]);
    expect(accountWrites()).toEqual([]);
  });

  it("keeps the announcement open when recording on the account fails", async () => {
    const { result, store, accountWrites } = setup({ accountWriteStatus: 500 });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));
    await waitFor(() => expect(accountWrites()).toHaveLength(1));

    expect(store.get(whatsNewViewAtom)).toBe("announcement");
    expect(store.get(shownWhatsNewReleaseAtom)).toBe(ORGANIZATIONS_RELEASE_ID);
    expect(store.get(seenWhatsNewReleasesAtom)).toEqual([ORGANIZATIONS_RELEASE_ID]);
  });

  it("tracks which release opened and what opened it", () => {
    const { result, analyticsService } = setup();

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    expect(analyticsService.track).toHaveBeenCalledWith("whats_new_opened", { category: "user", release: ORGANIZATIONS_RELEASE_ID, trigger: "first_visit" });
  });

  function setup(input: { seenReleases?: string[]; available?: WhatsNewReleaseId[]; isSignedIn?: boolean; accountWriteStatus?: number } = {}) {
    localStorage.removeItem("console.whatsNew.seen");
    const store = createStore();
    store.set(seenWhatsNewReleasesAtom, input.seenReleases ?? []);
    const analyticsService = mock<AnalyticsService>();
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      input.accountWriteStatus ? jsonResponse({ message: "failed" }, input.accountWriteStatus) : new Response(null, { status: 204 })
    );
    const api = createProxy(createApiSdk({ baseUrl: "", fetch }));
    const audience = { available: input.available ?? [ORGANIZATIONS_RELEASE_ID], news: null };
    const dependencies: typeof DEPENDENCIES = {
      useWhatsNewAudience: () => audience,
      useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user: input.isSignedIn === false ? undefined : buildUser() })
    };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <JotaiProvider store={store}>
        <TestContainerProvider services={{ analyticsService: () => analyticsService, api: () => api }}>{children}</TestContainerProvider>
      </JotaiProvider>
    );

    const { result } = renderHook(() => useOpenWhatsNew(dependencies), { wrapper });

    const accountWrites = () =>
      fetch.mock.calls
        .filter(([url, init]) => String(url).endsWith("/v1/user/markWhatsNewReleasesSeen") && init?.method?.toUpperCase() === "POST")
        .map(([, init]) => JSON.parse(String(init?.body)));

    return { result, store, analyticsService, accountWrites };
  }
});
