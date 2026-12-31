import { afterEach, describe, expect, it, vi } from "vitest";

import { UrlService } from "@src/utils/urlUtils";
import { dropAutoDeployStartHandover, handOverAutoDeployStartOnUnload, takeHandedOverAutoDeployStart } from "./autoDeployStartHandover";

const HELLO_WORLD_URL = UrlService.configureDeployment({ templateId: "hello-world", sdlStrategy: "default", bidStrategy: "auto" });

const CONSOLE_PAGE = "http://localhost:3000/onboarding";

describe("autoDeployStartHandover", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    dropAutoDeployStartHandover();
    window.history.replaceState(null, "", "/");
  });

  it.each(["beforeunload", "pagehide"])("hands the start to the full load of the page its button opens, on %s", unloadEvent => {
    const { loadPage } = setup({ unloadEvent });

    expect(loadPage()).toBe("hello-world");
  });

  it("hands a start over once", () => {
    const { loadPage } = setup({});
    loadPage();

    expect(loadPage()).toBeNull();
  });

  it("hands nothing to a page load no deploy button led to", () => {
    const { loadPage } = setup({ templateId: null });

    expect(loadPage()).toBeNull();
  });

  it("keeps the start out of the storage another tab could copy while the page is still open", () => {
    setup({ unloadEvent: null });

    expect(window.sessionStorage.getItem("auto-deploy-start")).toBeNull();
  });

  it("stores nothing once the start is dropped", () => {
    const { loadPage } = setup({ unloadEvent: null });

    dropAutoDeployStartHandover();
    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new Event("pagehide"));

    expect(loadPage()).toBeNull();
  });

  it("forgets a stored start when it is dropped", () => {
    const { loadPage } = setup({ unloadEvent: "beforeunload" });

    dropAutoDeployStartHandover();

    expect(loadPage()).toBeNull();
  });

  it("doesn't hand the start over again from a page the back button restored", () => {
    const { loadPage } = setup({ unloadEvent: "pagehide" });
    loadPage();

    window.dispatchEvent(new Event("pagehide"));

    expect(loadPage()).toBeNull();
  });

  it("hands over only the last start", () => {
    setup({ templateId: "llama", unloadEvent: null });
    const { loadPage } = setup({});

    expect(loadPage()).toBe("hello-world");
  });

  it.each([
    { arrival: "a reload", navigationType: "reload" },
    { arrival: "a back or forward navigation", navigationType: "back_forward" },
    { arrival: "a browser that doesn't say how it arrived", navigationType: undefined },
    { arrival: "a link from another site", referrer: "https://example.com/" },
    { arrival: "a site whose address starts like the console's", referrer: "http://localhost:30001/" },
    { arrival: "a pasted link", referrer: "" },
    { arrival: "another template", url: HELLO_WORLD_URL.replace("hello-world", "llama") },
    { arrival: "the form's address", url: "/new-deployment/configure?templateId=hello-world" },
    { arrival: "an existing deployment", url: HELLO_WORLD_URL.replace("/configure", "/configure/123") },
    { arrival: "a reservation the button didn't name", url: `${HELLO_WORLD_URL}&reservation=res-1` },
    { arrival: "another page", url: "/deployments" }
  ])("starts nothing from $arrival, and uses the start up", ({ arrival: _, ...page }) => {
    const { loadPage } = setup({});

    expect(loadPage(page)).toBeNull();
    expect(loadPage()).toBeNull();
  });

  it.each([
    { secondsSinceClick: 60, handedOver: "hello-world" },
    { secondsSinceClick: 61, handedOver: null }
  ])("answers $handedOver $secondsSinceClick seconds after the click", ({ secondsSinceClick, handedOver }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { loadPage } = setup({});

    vi.setSystemTime(Date.now() + secondsSinceClick * 1000);

    expect(loadPage()).toBe(handedOver);
  });

  it("starts nothing when the stored start can't be read", () => {
    const { loadPage } = setup({ templateId: null });
    window.sessionStorage.setItem("auto-deploy-start", "{");

    expect(loadPage()).toBeNull();
  });

  it("carries on without a handover when the browser blocks session storage", () => {
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    const { loadPage } = setup({});

    expect(loadPage()).toBeNull();
  });

  it("starts nothing while rendering on the server", () => {
    vi.stubGlobal("window", undefined);

    expect(takeHandedOverAutoDeployStart()).toBeNull();
  });

  type PageLoad = { url?: string; navigationType?: string; referrer?: string };

  function setup(input: { templateId?: string | null; unloadEvent?: string | null }) {
    const { templateId = "hello-world", unloadEvent = "beforeunload" } = input;
    if (templateId) handOverAutoDeployStartOnUnload(templateId);
    if (unloadEvent) window.dispatchEvent(new Event(unloadEvent));

    const loadPage = (page: PageLoad = {}) => {
      const { url, navigationType, referrer } = { url: HELLO_WORLD_URL, navigationType: "navigate", referrer: CONSOLE_PAGE, ...page };
      window.history.replaceState(null, "", url);
      vi.spyOn(document, "referrer", "get").mockReturnValue(referrer);
      vi.stubGlobal("performance", { getEntriesByType: () => (navigationType ? [{ type: navigationType }] : []) });
      return takeHandedOverAutoDeployStart();
    };

    return { loadPage };
  }
});
