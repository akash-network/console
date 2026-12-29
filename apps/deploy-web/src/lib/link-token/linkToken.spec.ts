import { afterEach, describe, expect, it, vi } from "vitest";

import { INVITATION_TOKEN_STORAGE_KEY } from "@src/lib/organization-invitation/invitation-token-storage";
import { keepLinkTokensOutOfAddress, takeLinkToken } from "./linkToken";

describe("linkToken", () => {
  afterEach(() => {
    takeLinkToken();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  describe(keepLinkTokensOutOfAddress.name, () => {
    it("takes the token out of the address the page opened with and keeps the rest", () => {
      const { stop } = setup({ url: "/user/confirm-delete?ref=email#token=abc_-123", historyState: { idx: 3 } });

      expect(window.location.href).toBe("http://localhost:3000/user/confirm-delete?ref=email");
      expect(window.history.state).toEqual({ idx: 3 });
      expect(takeLinkToken()).toBe("abc_-123");
      stop();
    });

    it.each(["popstate", "hashchange"])("takes the token out of a link opened in the running page, on %s", eventName => {
      const { stop } = setup({ url: "/invitations" });

      window.history.replaceState(null, "", "/invitations#token=later");
      window.dispatchEvent(new Event(eventName));

      expect(window.location.hash).toBe("");
      expect(takeLinkToken()).toBe("later");
      stop();
    });

    it("keeps an invitation for a reload that comes before its page has read it", () => {
      const { stop } = setup({ url: "/invitations#token=abc" });

      expect(window.sessionStorage.getItem(INVITATION_TOKEN_STORAGE_KEY)).toBe("abc");
      stop();
    });

    it("stores no other link's token", () => {
      const { stop } = setup({ url: "/user/confirm-delete#token=abc" });

      expect(window.sessionStorage).toHaveLength(0);
      stop();
    });

    it("leaves a fragment without a token in the address", () => {
      const { stop } = setup({ url: "/deployments/1#logs" });

      expect(window.location.hash).toBe("#logs");
      expect(takeLinkToken()).toBeNull();
      stop();
    });
  });

  describe(takeLinkToken.name, () => {
    it("hands the token over once", () => {
      window.history.replaceState(null, "", "/invitations#token=abc");

      expect(takeLinkToken()).toBe("abc");
      expect(takeLinkToken()).toBeNull();
      expect(window.location.hash).toBe("");
    });

    it("keeps a token from a page its link did not open", () => {
      const { stop } = setup({ url: "/invitations#token=abc" });

      window.history.replaceState(null, "", "/user/confirm-delete");
      expect(takeLinkToken()).toBeNull();

      window.history.replaceState(null, "", "/invitations");
      expect(takeLinkToken()).toBe("abc");
      stop();
    });
  });

  function setup(input: { url: string; historyState?: unknown }) {
    window.history.replaceState(input.historyState ?? null, "", input.url);
    const addEventListener = vi.spyOn(window, "addEventListener");
    keepLinkTokensOutOfAddress();
    const listeners = [...addEventListener.mock.calls];

    return { stop: () => listeners.forEach(([eventName, listener]) => window.removeEventListener(eventName, listener)) };
  }
});
