import type { PropsWithChildren } from "react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UrlService } from "@src/utils/urlUtils";
import { useMarkAutoDeployStart, useTakeAutoDeployStart } from "./useAutoDeployStart";

import { act, cleanup, renderHook } from "@testing-library/react";

type Location = Parameters<typeof useTakeAutoDeployStart>[0];

type ScreenState = Parameters<typeof useTakeAutoDeployStart>[1];

type AutoDeployStartHooks = { useMarkAutoDeployStart: typeof useMarkAutoDeployStart; useTakeAutoDeployStart: typeof useTakeAutoDeployStart };

const CONSOLE_START_URL = { sdlStrategy: "default", bidStrategy: "auto" } as const;

describe(useTakeAutoDeployStart.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("starts the template a deploy button marked before the screen opened", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");

    expect(openScreen({ templateId: "hello-world" }).result.current).toEqual({ templateId: "hello-world", key: 0 });
  });

  it("opens the form when no deploy button marked a template", () => {
    const { openScreen } = setup();

    expect(openScreen({ templateId: "hello-world" }).result.current).toEqual({ templateId: null, key: 0 });
  });

  it("opens the form when the mark is for another template", () => {
    const { mark, openScreen } = setup();
    mark("tpl-1");

    expect(openScreen({ templateId: "hello-world" }).result.current.templateId).toBeNull();
  });

  it("opens the form for a URL naming an existing deployment, even with its template marked", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");

    expect(openScreen({ templateId: "hello-world", dseq: "123" }).result.current.templateId).toBeNull();
  });

  it("leaves nothing for a later screen once one took the mark", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    openScreen({ templateId: "hello-world" }).unmount();

    expect(openScreen({ templateId: "hello-world" }).result.current.templateId).toBeNull();
  });

  it("takes a mark set while it is open, leaving nothing for a later screen", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });
    mark("hello-world");
    screen.unmount();

    expect(openScreen({ templateId: "hello-world" }).result.current.templateId).toBeNull();
  });

  it("starts afresh for a template marked while the screen is open once the URL moves to it", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });

    mark("hello-world");
    screen.navigate({ templateId: "hello-world" });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 1 });
  });

  it("starts afresh when the mark and the URL it pushes land together", () => {
    const { markHook, openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });

    act(() => {
      markHook.result.current("hello-world");
      screen.rerender({ location: { templateId: "hello-world" }, state: { hasStartedDeploying: false } });
    });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 1 });
  });

  it("keeps the form when the URL moves to a template no deploy button marked", () => {
    const { openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });

    screen.navigate({ templateId: "hello-world" });

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("keeps the form when the URL moves to another template than the one marked", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });

    mark("llama");
    screen.navigate({ templateId: "hello-world" });

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("drops a mark the next URL template doesn't match, so it never starts a later one", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "tpl-1" });
    mark("hello-world");
    screen.navigate({ templateId: "llama" });

    screen.navigate({ templateId: "hello-world" });

    expect(screen.result.current.templateId).toBeNull();
  });

  it("keeps its start while the flow writes the created deployment into the URL", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    const screen = openScreen({ templateId: "hello-world" });

    screen.navigate({ templateId: "hello-world", dseq: "1000" });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 0 });
  });

  it("opens the form when the URL moves off the template it started", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    const screen = openScreen({ templateId: "hello-world" });

    screen.navigate({ templateId: "tpl-1" });

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("keeps the screen when the template it is deploying is marked again", () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    const screen = openScreen({ templateId: "hello-world", ...CONSOLE_START_URL });

    mark("hello-world");
    screen.navigate({ templateId: "hello-world", ...CONSOLE_START_URL });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 0 });
  });

  it("starts afresh the template already on a screen that hasn't started deploying, once the click's push lands", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1" });

    mark("hello-world");
    screen.navigate({ templateId: "hello-world", ...CONSOLE_START_URL });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 1 });
  });

  it("starts the template already on screen when the mark and the push land together", () => {
    const { markHook, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1" });

    act(() => {
      markHook.result.current("hello-world");
      screen.rerender({ location: { templateId: "hello-world", ...CONSOLE_START_URL }, state: { hasStartedDeploying: false } });
    });

    expect(screen.result.current).toEqual({ templateId: "hello-world", key: 1 });
  });

  it("waits for the click's push before starting the template already on screen", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1", ...CONSOLE_START_URL });

    mark("hello-world");

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it.each([
    { url: "the form strategy", location: { templateId: "hello-world", sdlStrategy: "edit", bidStrategy: "auto" } },
    { url: "the manual bid strategy", location: { templateId: "hello-world", sdlStrategy: "default", bidStrategy: "select" } },
    { url: "a draft id", location: { templateId: "hello-world", draftId: "draft-2", ...CONSOLE_START_URL } }
  ] as const)("doesn't start the template already on screen for a URL carrying $url", ({ location }) => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1" });

    mark("hello-world");
    screen.navigate(location);

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("doesn't start the template already on a screen that has started deploying", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1" }, { hasStartedDeploying: true });

    mark("hello-world");
    screen.navigate({ templateId: "hello-world", ...CONSOLE_START_URL }, { hasStartedDeploying: true });

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("doesn't start the template already on screen for a mark of another template", () => {
    const { mark, openScreen } = setup();
    const screen = openScreen({ templateId: "hello-world", draftId: "draft-1" });

    mark("llama");
    screen.navigate({ templateId: "hello-world", ...CONSOLE_START_URL });

    expect(screen.result.current).toEqual({ templateId: null, key: 0 });
  });

  it("starts the marked template when the click ends in a full page load", async () => {
    const { mark } = setup();
    mark("hello-world");

    const { openScreen } = setup(await loadConfigurePage("hello-world"));

    expect(openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current).toEqual({ templateId: "hello-world", key: 0 });
  });

  it("starts it once, so loading the page again opens the form", async () => {
    const { mark } = setup();
    mark("hello-world");
    const firstLoad = setup(await loadConfigurePage("hello-world"));
    firstLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL });

    const secondLoad = setup(await loadConfigurePage("hello-world"));

    expect(secondLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current.templateId).toBeNull();
  });

  it("leaves nothing for a page load once a screen started the template", async () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    openScreen({ templateId: "hello-world", ...CONSOLE_START_URL });

    const nextLoad = setup(await loadConfigurePage("hello-world"));

    expect(nextLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current.templateId).toBeNull();
  });

  it("leaves nothing for a page load when the template being deployed is marked again", async () => {
    const { mark, openScreen } = setup();
    mark("hello-world");
    openScreen({ templateId: "hello-world", ...CONSOLE_START_URL });
    mark("hello-world");

    const nextLoad = setup(await loadConfigurePage("hello-world"));

    expect(nextLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current.templateId).toBeNull();
  });

  it("starts another template marked while one is deploying when that click ends in a full page load", async () => {
    const { mark, openScreen } = setup();
    mark("llama");
    openScreen({ templateId: "llama", ...CONSOLE_START_URL }, { hasStartedDeploying: true });
    mark("hello-world");

    const nextLoad = setup(await loadConfigurePage("hello-world"));

    expect(nextLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current.templateId).toBe("hello-world");
  });

  it("starts a template marked on the form when that click ends in a full page load", async () => {
    const { mark, openScreen } = setup();
    openScreen({ templateId: "tpl-1" });
    mark("hello-world");

    const nextLoad = setup(await loadConfigurePage("hello-world"));

    expect(nextLoad.openScreen({ templateId: "hello-world", ...CONSOLE_START_URL }).result.current.templateId).toBe("hello-world");
  });

  async function loadConfigurePage(templateId: string): Promise<AutoDeployStartHooks> {
    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new Event("pagehide"));
    cleanup();
    window.history.replaceState(null, "", UrlService.configureDeployment({ templateId, ...CONSOLE_START_URL }));
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/onboarding`);
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "navigate" }] });
    vi.resetModules();
    return await import("./useAutoDeployStart");
  }

  function setup(hooks: AutoDeployStartHooks = { useMarkAutoDeployStart, useTakeAutoDeployStart }) {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const markHook = renderHook(() => hooks.useMarkAutoDeployStart(), { wrapper });

    return {
      markHook,
      mark: (templateId: string) => act(() => markHook.result.current(templateId)),
      openScreen: (location: Location, state: ScreenState = { hasStartedDeploying: false }) => {
        const screen = renderHook(({ location, state }: { location: Location; state: ScreenState }) => hooks.useTakeAutoDeployStart(location, state), {
          initialProps: { location, state },
          wrapper
        });
        return { ...screen, navigate: (next: Location, nextState: ScreenState = state) => screen.rerender({ location: next, state: nextState }) };
      }
    };
  }
});
