import { createStore, Provider as JotaiProvider } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES as IS_ONBOARDED_DEPENDENCIES } from "@src/hooks/useIsOnboarded";
import { useIsOnboarded } from "@src/hooks/useIsOnboarded";
import type { WhatsNewView } from "@src/store/whatsNewStore";
import { seenWhatsNewReleasesAtom, whatsNewViewAtom } from "@src/store/whatsNewStore";
import { ORGANIZATIONS_RELEASE_ID } from "../organizationsRelease";
import type { WhatsNewReleaseId } from "../releases";
import { SIDEKICK_RELEASE_ID, SIDEKICK_RELEASED_AT } from "../sidekickRelease";
import type { DEPENDENCIES as AUDIENCE_DEPENDENCIES } from "../useWhatsNewAudience";
import { useWhatsNewAudience } from "../useWhatsNewAudience";
import type { DEPENDENCIES } from "./WhatsNewAutoOpen";
import { WhatsNewAutoOpen } from "./WhatsNewAutoOpen";

import { act, render } from "@testing-library/react";
import { buildUser } from "@tests/seeders/user";

type OtherDialog = { role: string; state: string } | null;

describe(WhatsNewAutoOpen.name, () => {
  it("announces the newest unseen release a moment after the home page settles", () => {
    const { openWhatsNew } = setup();

    act(() => vi.advanceTimersByTime(1099));
    expect(openWhatsNew).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(openWhatsNew).toHaveBeenCalledExactlyOnceWith("first_visit", ORGANIZATIONS_RELEASE_ID);
  });

  it("stays quiet once this browser has seen the release", () => {
    const { openWhatsNew } = setup({ seenReleases: [ORGANIZATIONS_RELEASE_ID] });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("stays quiet when the account saw the release on another browser", () => {
    const { openWhatsNew } = setup({ seenOnAccount: [ORGANIZATIONS_RELEASE_ID] });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("still announces when the account saw only other releases on another browser", () => {
    const { openWhatsNew } = setup({ seenOnAccount: ["older-release"] });

    act(() => vi.advanceTimersByTime(1100));

    expect(openWhatsNew).toHaveBeenCalledExactlyOnceWith("first_visit", ORGANIZATIONS_RELEASE_ID);
  });

  it("waits while the user is still loading", () => {
    const { openWhatsNew } = setup({ isUserLoading: true, news: null });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("still announces when only other releases were seen", () => {
    const { openWhatsNew } = setup({ seenReleases: ["older-release"] });

    act(() => vi.advanceTimersByTime(1100));

    expect(openWhatsNew).toHaveBeenCalledOnce();
  });

  it("stays quiet when no release is news to this account", () => {
    const { openWhatsNew } = setup({ news: [] });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("waits until every release rule is decided, so an older release never jumps ahead of a newer one", () => {
    const { openWhatsNew, rerenderWith } = setup({ news: null });

    act(() => vi.advanceTimersByTime(5000));
    expect(openWhatsNew).not.toHaveBeenCalled();

    rerenderWith({ news: [ORGANIZATIONS_RELEASE_ID] });
    act(() => vi.advanceTimersByTime(1100));
    expect(openWhatsNew).toHaveBeenCalledOnce();
  });

  describe("when the user is not on the home page", () => {
    it.each(["/templates", "/deployments/123", "/new-deployment/configure", "/onboarding", "/invitations/abc"])(
      "stays quiet on %s, then announces once they land on home",
      pathname => {
        const { openWhatsNew, rerenderWith } = setup({ pathname });

        act(() => vi.advanceTimersByTime(5000));
        expect(openWhatsNew).not.toHaveBeenCalled();

        rerenderWith({ pathname: "/projects" });
        act(() => vi.advanceTimersByTime(1100));
        expect(openWhatsNew).toHaveBeenCalledOnce();
      }
    );

    it("waits until the router knows the page", () => {
      const { openWhatsNew } = setup({ pathname: null });

      act(() => vi.advanceTimersByTime(5000));

      expect(openWhatsNew).not.toHaveBeenCalled();
    });

    it("cancels a pending announcement when the user leaves home first", () => {
      const { openWhatsNew, rerenderWith } = setup();

      act(() => vi.advanceTimersByTime(500));
      rerenderWith({ pathname: "/templates" });
      act(() => vi.advanceTimersByTime(5000));

      expect(openWhatsNew).not.toHaveBeenCalled();
    });
  });

  it("stays quiet on the deployment list, which is no longer home", () => {
    const { openWhatsNew } = setup({ pathname: "/deployments" });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("stays quiet until the user has finished onboarding, then announces on their next look at home", () => {
    const { openWhatsNew, rerenderWith } = setup({ isOnboarded: false });

    act(() => vi.advanceTimersByTime(5000));
    expect(openWhatsNew).not.toHaveBeenCalled();

    rerenderWith({ isOnboarded: true });
    act(() => vi.advanceTimersByTime(1100));
    expect(openWhatsNew).toHaveBeenCalledOnce();
  });

  describe("when the account skipped onboarding", () => {
    it("stays quiet for an account created after the newest release shipped", () => {
      const { openWhatsNew } = setup({ accountThatSkippedOnboarding: { createdAt: SIDEKICK_RELEASED_AT.toISOString() } });

      act(() => vi.advanceTimersByTime(5000));

      expect(openWhatsNew).not.toHaveBeenCalled();
    });

    it("announces the newest release to an account created before it shipped", () => {
      const { openWhatsNew } = setup({ accountThatSkippedOnboarding: { createdAt: new Date(SIDEKICK_RELEASED_AT.getTime() - 1).toISOString() } });

      act(() => vi.advanceTimersByTime(1100));

      expect(openWhatsNew).toHaveBeenCalledExactlyOnceWith("first_visit", SIDEKICK_RELEASE_ID);
    });
  });

  it("waits for the organization to load, since the announcement depends on its type", () => {
    const { openWhatsNew, rerenderWith } = setup({ isOrganizationLoading: true });

    act(() => vi.advanceTimersByTime(5000));
    expect(openWhatsNew).not.toHaveBeenCalled();

    rerenderWith({ isOrganizationLoading: false });
    act(() => vi.advanceTimersByTime(1100));
    expect(openWhatsNew).toHaveBeenCalledOnce();
  });

  it("waits while the organization fails to load, so a team member is not shown the personal account's version", () => {
    const { openWhatsNew, rerenderWith } = setup({ hasOrganizationFailedToLoad: true });

    act(() => vi.advanceTimersByTime(5000));
    expect(openWhatsNew).not.toHaveBeenCalled();

    rerenderWith({ hasOrganizationFailedToLoad: false });
    act(() => vi.advanceTimersByTime(1100));
    expect(openWhatsNew).toHaveBeenCalledOnce();
  });

  it("stays quiet while the announcement or its tour is already showing", () => {
    const { openWhatsNew } = setup({ view: "tour" });

    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it("cancels a pending announcement when the page goes away", () => {
    const { openWhatsNew, unmount } = setup();

    act(() => vi.advanceTimersByTime(500));
    unmount();
    act(() => vi.advanceTimersByTime(5000));

    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  describe("when another dialog or menu is open", () => {
    it.each(["dialog", "alertdialog", "menu"])("holds the announcement while an open %s is showing, then makes it once it closes", role => {
      const { openWhatsNew, rerenderWith } = setup({ otherDialog: { role, state: "open" } });

      act(() => vi.advanceTimersByTime(5000));
      expect(openWhatsNew).not.toHaveBeenCalled();

      rerenderWith({ otherDialog: null });
      act(() => vi.advanceTimersByTime(1100));
      expect(openWhatsNew).toHaveBeenCalledExactlyOnceWith("first_visit", ORGANIZATIONS_RELEASE_ID);
    });

    it("does not wait for a dialog that is closing", () => {
      const { openWhatsNew } = setup({ otherDialog: { role: "dialog", state: "closed" } });

      act(() => vi.advanceTimersByTime(1100));

      expect(openWhatsNew).toHaveBeenCalledOnce();
    });

    it("cancels a held announcement when the page goes away", () => {
      const { openWhatsNew, unmount } = setup({ otherDialog: { role: "dialog", state: "open" } });

      act(() => vi.advanceTimersByTime(1500));
      unmount();
      act(() => vi.advanceTimersByTime(5000));

      expect(openWhatsNew).not.toHaveBeenCalled();
    });
  });

  function setup(
    input: {
      seenReleases?: string[];
      seenOnAccount?: string[];
      isUserLoading?: boolean;
      view?: WhatsNewView;
      pathname?: string | null;
      isOnboarded?: boolean;
      isOrganizationLoading?: boolean;
      hasOrganizationFailedToLoad?: boolean;
      otherDialog?: OtherDialog;
      news?: WhatsNewReleaseId[] | null;
      accountThatSkippedOnboarding?: { createdAt: string };
    } = {}
  ) {
    vi.useFakeTimers();
    localStorage.removeItem("console.whatsNew.seen");
    const store = createStore();
    store.set(seenWhatsNewReleasesAtom, input.seenReleases ?? []);
    store.set(whatsNewViewAtom, input.view ?? null);
    const openWhatsNew = vi.fn<ReturnType<typeof DEPENDENCIES.useOpenWhatsNew>>();
    const skipper = input.accountThatSkippedOnboarding;
    const user = input.isUserLoading
      ? undefined
      : buildUser({ whatsNewSeenReleaseIds: input.seenOnAccount, ...(skipper && { createdAt: skipper.createdAt, onboardingSkippedAt: skipper.createdAt }) });
    const useUser: typeof DEPENDENCIES.useUser = () => mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user, isLoading: !!input.isUserLoading });
    const useIsOnboardedAfterSkipping: typeof DEPENDENCIES.useIsOnboarded = () =>
      useIsOnboarded({
        useUser,
        useWallet: () => mock<ReturnType<typeof IS_ONBOARDED_DEPENDENCIES.useWallet>>({ hasWallet: false }),
        useLeaseExistenceQuery: () => mock<ReturnType<typeof IS_ONBOARDED_DEPENDENCIES.useLeaseExistenceQuery>>({ data: false }),
        useActiveOrganization: () => mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization: undefined })
      });
    const useAudienceThatNeverUsedSidekick: typeof DEPENDENCIES.useWhatsNewAudience = () =>
      useWhatsNewAudience({
        useUser,
        useFlag: () => false,
        useAssistantPrivacyQuery: () =>
          mock<ReturnType<typeof AUDIENCE_DEPENDENCIES.useAssistantPrivacyQuery>>({
            data: { consent: null, storedConversationCount: 0 },
            isError: false
          })
      });

    type PageState = {
      pathname: string | null;
      isOnboarded: boolean;
      isOrganizationLoading: boolean;
      hasOrganizationFailedToLoad: boolean;
      otherDialog: OtherDialog;
      news: WhatsNewReleaseId[] | null;
    };
    const dependenciesFor = (state: PageState): typeof DEPENDENCIES => ({
      usePathname: () => state.pathname as string,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ isLoading: state.isOrganizationLoading, isError: state.hasOrganizationFailedToLoad }),
      useIsOnboarded: skipper ? useIsOnboardedAfterSkipping : () => state.isOnboarded,
      useWhatsNewAudience: skipper ? useAudienceThatNeverUsedSidekick : () => ({ available: [ORGANIZATIONS_RELEASE_ID], news: state.news }),
      useOpenWhatsNew: () => openWhatsNew,
      useUser
    });
    const renderWith = (state: PageState) => (
      <JotaiProvider store={store}>
        {state.otherDialog && <div role={state.otherDialog.role} data-state={state.otherDialog.state} aria-label="Other dialog" />}
        <WhatsNewAutoOpen dependencies={dependenciesFor(state)} />
      </JotaiProvider>
    );
    const initialState: PageState = {
      pathname: input.pathname === undefined ? "/projects" : input.pathname,
      isOnboarded: input.isOnboarded ?? true,
      isOrganizationLoading: input.isOrganizationLoading ?? false,
      hasOrganizationFailedToLoad: input.hasOrganizationFailedToLoad ?? false,
      otherDialog: input.otherDialog ?? null,
      news: input.news === undefined ? [ORGANIZATIONS_RELEASE_ID] : input.news
    };

    const { rerender, unmount } = render(renderWith(initialState));

    return { openWhatsNew, unmount, rerenderWith: (state: Partial<PageState>) => rerender(renderWith({ ...initialState, ...state })) };
  }
});
