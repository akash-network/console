import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { envSchema } from "@src/cloudflare/config/env.config";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";
import { CloudflareOauthService } from "./cloudflare-oauth.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

const CLIENT_ID = "client-id";
const CLIENT_SECRET = "client:secret/1";
const CODE = "one-time-code";
const VERIFIER = "code-verifier";
const REFRESH_TOKEN = "refresh-token-1";
const GRANT = { access_token: "access-token-2", refresh_token: "refresh-token-2", expires_in: 3600, token_type: "bearer" };
const CALLBACK_URL = "https://console.example.com/organization/cloudflare/callback";

describe(CloudflareOauthService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("authorizeUrl", () => {
    it("asks only for DNS access, sending a digest of the verifier instead of the verifier", () => {
      const { service } = setup();

      const url = new URL(service.authorizeUrl({ state: "sealed state", codeVerifier: VERIFIER }));

      expect(`${url.origin}${url.pathname}`).toBe("https://dash.cloudflare.com/oauth2/auth");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        response_type: "code",
        client_id: CLIENT_ID,
        redirect_uri: CALLBACK_URL,
        scope: "zone.read dns.read dns.write offline_access",
        state: "sealed state",
        code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
        code_challenge_method: "S256"
      });
      expect(url.toString()).not.toContain(VERIFIER);
      expect(url.toString()).not.toContain("secret");
    });
  });

  describe("exchangeCode", () => {
    it("trades the code for a grant, refusing redirects and bounding the wait", async () => {
      vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
      const { service, fetchMock } = setup();

      expect(await service.exchangeCode({ code: CODE, codeVerifier: VERIFIER })).toEqual({
        accessToken: "access-token-2",
        refreshToken: "refresh-token-2",
        expiresAt: new Date("2027-01-01T01:00:00Z")
      });

      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe("https://dash.cloudflare.com/oauth2/token");
      expect(request).toMatchObject({
        method: "POST",
        headers: { Accept: "application/json", Authorization: `Basic ${Buffer.from("client-id:client%3Asecret%2F1").toString("base64")}` },
        redirect: "error",
        signal: expect.any(AbortSignal)
      });
      expect(sentBody(fetchMock)).toEqual({ grant_type: "authorization_code", code: CODE, redirect_uri: CALLBACK_URL, code_verifier: VERIFIER });
    });

    it("reports a code Cloudflare refuses", async () => {
      const { service } = setup({ status: 400, body: { error: "invalid_grant" } });

      expect(await service.exchangeCode({ code: CODE, codeVerifier: VERIFIER })).toBeUndefined();
    });

    it("refuses a grant that can't be renewed", async () => {
      const { service, logger } = setup({ body: { ...GRANT, refresh_token: undefined } });

      await expect(service.exchangeCode({ code: CODE, codeVerifier: VERIFIER })).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(logger.warn).toHaveBeenCalledWith({
        event: "CLOUDFLARE_OAUTH_REQUEST_FAILED",
        operation: "exchange_code",
        reason: "unexpected_answer",
        status: 200
      });
    });
  });

  describe("renew", () => {
    it("trades the refresh token for the next grant", async () => {
      const { service, fetchMock } = setup();

      expect(await service.renew(REFRESH_TOKEN)).toMatchObject({ accessToken: "access-token-2", refreshToken: "refresh-token-2" });
      expect(sentBody(fetchMock)).toEqual({ grant_type: "refresh_token", refresh_token: REFRESH_TOKEN });
    });

    it("keeps the current refresh token when Cloudflare sends no new one", async () => {
      const { service } = setup({ body: { ...GRANT, refresh_token: undefined } });

      expect(await service.renew(REFRESH_TOKEN)).toMatchObject({ accessToken: "access-token-2", refreshToken: REFRESH_TOKEN });
    });

    it("reports an authorization Cloudflare no longer honors", async () => {
      const { service, logger } = setup({ status: 400, body: { error: "invalid_grant", error_description: REFRESH_TOKEN } });

      expect(await service.renew(REFRESH_TOKEN)).toBeUndefined();
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it.each([
      { status: 401, body: { error: "invalid_client" }, reason: "refused" },
      { status: 400, body: { error: "invalid_scope" }, reason: "refused" },
      { status: 429, body: {}, reason: "refused" },
      { status: 503, body: "<html>", reason: "refused" },
      { status: 200, body: "<html>", reason: "unexpected_answer" },
      { status: 200, body: { ...GRANT, expires_in: 0 }, reason: "unexpected_answer" },
      { status: 200, body: { ...GRANT, access_token: "" }, reason: "unexpected_answer" }
    ])("doesn't take $status $body for a withdrawn authorization", async ({ status, body, reason }) => {
      const { service, logger } = setup({ status, body });

      await expect(service.renew(REFRESH_TOKEN)).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_OAUTH_REQUEST_FAILED", operation: "renew", reason, status });
    });

    it("never lets a token or the secret into the error or the logs", async () => {
      const { service, logger, fetchMock } = setup();
      fetchMock.mockRejectedValue(new Error(`failed with ${REFRESH_TOKEN} ${CLIENT_SECRET}`));

      const error = await service.renew(REFRESH_TOKEN).catch(caught => caught);

      expect(error).toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify([error, error.message, error.stack, logger.warn.mock.calls])).not.toMatch(/refresh-token-1|client:secret/);
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_OAUTH_REQUEST_FAILED", operation: "renew", reason: "unreachable" });
    });
  });

  describe("revoke", () => {
    it("gives the refresh token up", async () => {
      const { service, fetchMock } = setup({ body: "" });

      await service.revoke(REFRESH_TOKEN);

      expect(fetchMock.mock.calls[0][0]).toBe("https://dash.cloudflare.com/oauth2/revoke");
      expect(sentBody(fetchMock)).toEqual({ token: REFRESH_TOKEN, token_type_hint: "refresh_token" });
    });

    it("reports when Cloudflare didn't take it", async () => {
      const { service, logger } = setup({ status: 500 });

      await expect(service.revoke(REFRESH_TOKEN)).rejects.toMatchObject({ status: 503 });
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_OAUTH_REQUEST_FAILED", operation: "revoke", reason: "failed", status: 500 });
    });
  });

  describe("when the app isn't set up", () => {
    it.each(["CLOUDFLARE_OAUTH_CLIENT_ID", "CLOUDFLARE_OAUTH_CLIENT_SECRET"])("contacts nobody without a %s", async missing => {
      const { service, fetchMock } = setup({ env: { [missing]: "" } });

      expect(service.isConfigured).toBe(false);
      expect(() => service.authorizeUrl({ state: "state", codeVerifier: VERIFIER })).toThrow(
        expect.objectContaining({ status: 503, errorCode: "cloudflare_authorization_not_configured", message: expect.stringContaining("API token instead") })
      );
      await expect(service.renew(REFRESH_TOKEN)).rejects.toMatchObject({ errorCode: "cloudflare_authorization_not_configured" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("is set up once it has both its id and its secret", () => {
      expect(setup().service.isConfigured).toBe(true);
    });
  });

  function sentBody(fetchMock: ReturnType<typeof setup>["fetchMock"]) {
    return Object.fromEntries(fetchMock.mock.calls[0][1]?.body as URLSearchParams);
  }

  function setup(input: { status?: number; body?: unknown; env?: Record<string, string> } = {}) {
    const body = input.body ?? GRANT;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: input.status ?? 200 }));
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new CloudflareOauthService(
      envSchema.parse({ CLOUDFLARE_OAUTH_CLIENT_ID: CLIENT_ID, CLOUDFLARE_OAUTH_CLIENT_SECRET: CLIENT_SECRET, ...input.env }),
      mockConfigService<DeploymentConfigService>({ DEPLOY_WEB_BASE_URL: "https://console.example.com" }),
      vi.fn<CreateLogger>(() => logger)
    );

    return { service, fetchMock, logger };
  }
});
