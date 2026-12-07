import type { ReactNode } from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { createProxy } from "@akashnetwork/react-query-proxy";
import { describe, expect, it, vi } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";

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

  it("records on the account the releases the account has not seen yet", async () => {
    const { result, accountWrites } = setup({ seenOnAccount: ["older-release"] });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    await waitFor(() => expect(accountWrites()).toEqual([{ releaseIds: [ORGANIZATIONS_RELEASE_ID] }]));
  });

  it("does not record on the account a release the account has already seen", async () => {
    const { result, accountWrites } = setup({ seenOnAccount: [ORGANIZATIONS_RELEASE_ID] });

    act(() => result.current("account_menu"));
    await act(() => Promise.resolve());

    expect(accountWrites()).toEqual([]);
  });

  it("records on the account a release this browser saw before the account did", async () => {
    const { result, accountWrites } = setup({ seenReleases: [ORGANIZATIONS_RELEASE_ID], seenOnAccount: [] });

    act(() => result.current("account_menu"));

    await waitFor(() => expect(accountWrites()).toEqual([{ releaseIds: [ORGANIZATIONS_RELEASE_ID] }]));
  });

  it("retries recording on the account when the release is opened again after a failed write", async () => {
    const { result, accountWrites } = setup({ accountWriteStatus: 500 });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));
    await waitFor(() => expect(accountWrites()).toHaveLength(1));
    act(() => result.current("account_menu"));

    await waitFor(() => expect(accountWrites()).toHaveLength(2));
  });

  it("refreshes the session once the account has recorded the release", async () => {
    const { result, checkSession } = setup();

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));

    await waitFor(() => expect(checkSession).toHaveBeenCalledTimes(1));
  });

  it("keeps the session as is when recording on the account fails", async () => {
    const { result, accountWrites, checkSession } = setup({ accountWriteStatus: 500 });

    act(() => result.current("first_visit", ORGANIZATIONS_RELEASE_ID));
    await waitFor(() => expect(accountWrites()).toHaveLength(1));
    await act(() => Promise.resolve());

    expect(checkSession).not.toHaveBeenCalled();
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

  function setup(
    input: { seenReleases?: string[]; seenOnAccount?: string[]; available?: WhatsNewReleaseId[]; isSignedIn?: boolean; accountWriteStatus?: number } = {}
  ) {
    localStorage.removeItem("console.whatsNew.seen");
    const store = createStore();
    store.set(seenWhatsNewReleasesAtom, input.seenReleases ?? []);
    const analyticsService = mock<AnalyticsService>();
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      input.accountWriteStatus ? jsonResponse({ message: "failed" }, input.accountWriteStatus) : new Response(null, { status: 204 })
    );
    const api = createProxy(createApiSdk({ baseUrl: "", fetch }));
    const audience = { available: input.available ?? [ORGANIZATIONS_RELEASE_ID], news: null };
    const user = input.isSignedIn === false ? undefined : buildUser({ whatsNewSeenReleaseIds: input.seenOnAccount });
    const checkSession = vi.fn(async () => {});
    const dependencies: typeof DEPENDENCIES = {
      useWhatsNewAudience: () => audience,
      useUser: () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user, checkSession })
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

    return { result, store, analyticsService, accountWrites, checkSession };
  }
});
