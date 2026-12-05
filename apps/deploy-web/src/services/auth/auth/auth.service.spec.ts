import { mock } from "@akashnetwork/dev-config/test/mock";
import type { HttpClient } from "@akashnetwork/http-sdk";
import { describe, expect, it, vi } from "bun:test";

import { INVITATION_TOKEN_STORAGE_KEY } from "@src/lib/organization-invitation/invitation-token-storage";
import type { AuthUrlService } from "./auth.service";
import { AuthService } from "./auth.service";

describe(AuthService.name, () => {
  const mockSignupUrl = "https://auth.example.com/signup";
  const mockLogoutUrl = "https://auth.example.com/logout";

  describe("loginViaOauth", () => {
    it("calls signup URL without returnTo parameter", async () => {
      const { service, location } = setup();

      await service.loginViaOauth();

      expect(location.assign).toHaveBeenCalledWith(mockSignupUrl);
    });

    it("calls signup URL with returnTo parameter", async () => {
      const { service, location } = setup();
      const returnTo = "/dashboard";

      await service.loginViaOauth({ returnTo });

      expect(location.assign).toHaveBeenCalledWith(`${mockSignupUrl}?returnTo=${encodeURIComponent(returnTo)}`);
    });
  });

  describe("startEmailCode", () => {
    it("posts to /api/auth/email-code-start with the captcha token", async () => {
      const { service, httpClient } = setup();

      await service.startEmailCode({ email: "user@example.com", captchaToken: "tok" });

      expect(httpClient.post).toHaveBeenCalledWith("/api/auth/email-code-start", {
        email: "user@example.com",
        captchaToken: "tok"
      });
    });
  });

  describe("verifyEmailCode", () => {
    it("posts to /api/auth/email-code-verify with the code and captcha token", async () => {
      const { service, httpClient } = setup();

      await service.verifyEmailCode({ email: "user@example.com", code: "123456", captchaToken: "tok" });

      expect(httpClient.post).toHaveBeenCalledWith("/api/auth/email-code-verify", {
        email: "user@example.com",
        code: "123456",
        captchaToken: "tok"
      });
    });
  });

  describe("logout", () => {
    it("redirects to the logout URL", async () => {
      const { service, location } = setup();

      await service.logout();

      expect(location.assign).toHaveBeenCalledWith(mockLogoutUrl);
    });

    it("forgets a pending invitation token before leaving", async () => {
      const { service, location } = setup();
      window.sessionStorage.setItem(INVITATION_TOKEN_STORAGE_KEY, "token-1");
      let tokenAtRedirect: string | null = "unread";
      location.assign.mockImplementation(() => {
        tokenAtRedirect = window.sessionStorage.getItem(INVITATION_TOKEN_STORAGE_KEY);
      });

      await service.logout();

      expect(tokenAtRedirect).toBeNull();
    });

    it("deletes every cached response before leaving", async () => {
      const cacheStorage = mock<CacheStorage>({ keys: vi.fn().mockResolvedValue(["apis", "next-data"]), delete: vi.fn().mockResolvedValue(true) });
      const { service, location } = setup({ cacheStorage });
      let deletedAtRedirect: string[] = [];
      location.assign.mockImplementation(() => {
        deletedAtRedirect = cacheStorage.delete.mock.calls.map(([cacheName]) => cacheName);
      });

      await service.logout();

      expect(deletedAtRedirect).toEqual(["apis", "next-data"]);
    });

    it("still leaves when the browser refuses to list its caches", async () => {
      const cacheStorage = mock<CacheStorage>({ keys: vi.fn().mockRejectedValue(new DOMException("The operation is insecure.", "SecurityError")) });
      const { service, location } = setup({ cacheStorage });

      await service.logout();

      expect(cacheStorage.delete).not.toHaveBeenCalled();
      expect(location.assign).toHaveBeenCalledWith(mockLogoutUrl);
    });

    it("still leaves when a cache cannot be deleted", async () => {
      const cacheStorage = mock<CacheStorage>({
        keys: vi.fn().mockResolvedValue(["apis"]),
        delete: vi.fn().mockRejectedValue(new DOMException("The operation is insecure.", "SecurityError"))
      });
      const { service, location } = setup({ cacheStorage });

      await service.logout();

      expect(location.assign).toHaveBeenCalledWith(mockLogoutUrl);
    });
  });

  function setup(input?: { cacheStorage?: CacheStorage }) {
    const httpClient = mock<HttpClient>({
      get: vi.fn().mockResolvedValue({ data: {} })
    } as unknown as HttpClient);
    const urlService = mock<AuthUrlService>({
      signup: vi.fn().mockReturnValue(mockSignupUrl),
      logout: vi.fn().mockReturnValue(mockLogoutUrl)
    });
    const location = mock<Location>();

    const service = new AuthService(urlService, httpClient, location, input?.cacheStorage);

    return {
      service,
      httpClient,
      urlService,
      location
    };
  }
});
