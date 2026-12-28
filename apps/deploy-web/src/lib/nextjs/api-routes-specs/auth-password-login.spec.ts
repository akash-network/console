import type { LoggerService } from "@akashnetwork/logging";
import type { NextApiResponse } from "next";
import { Err, Ok } from "ts-results";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ACCOUNT_CREATED_COOKIE } from "@src/lib/analytics/account-created-cookie";
import { Session } from "@src/lib/auth0";
import { BROWSER_TIMEZONE_COOKIE_NAME } from "@src/lib/browser-timezone/browser-timezone-cookie";
import type { NextApiRequestWithServices } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import { REQ_SERVICES_KEY } from "@src/lib/nextjs/defineApiHandler/defineApiHandler";
import handler from "@src/pages/api/auth/password-login";
import type { AppServices } from "@src/services/app-di-container/server-di-container.service";
import type { SessionService } from "@src/services/session/session.service";

describe("POST /api/auth/password-login", () => {
  it("registers the sign-in with the API before starting the session", async () => {
    const { req, res, session, sessionService, setSession } = await callHandler({
      cookies: { [BROWSER_TIMEZONE_COOKIE_NAME]: "Europe/Paris", console_referral: "creator", "unleash-session-id": "browser-1" }
    });

    expect(sessionService.signIn).toHaveBeenCalledWith({ email: "user@example.com", password: "a-password" });
    expect(sessionService.createLocalUser).toHaveBeenCalledWith(session, { timezone: "Europe/Paris", referralCode: "creator", browserId: "browser-1" });
    expect(setSession).toHaveBeenCalledWith(req, res, session);
    expect(sessionService.createLocalUser.mock.invocationCallOrder[0]).toBeLessThan(setSession.mock.invocationCallOrder[0]);
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.setHeader).not.toHaveBeenCalledWith("Set-Cookie", expect.anything());
  });

  it("sets the account-created cookie when the sign-in creates the account", async () => {
    const { res } = await callHandler({ isNewUser: true });

    expect(res.setHeader).toHaveBeenCalledWith("Set-Cookie", [expect.stringContaining(`${ACCOUNT_CREATED_COOKIE}=1`)]);
  });

  it("reports a failed registration and still signs the user in", async () => {
    const createLocalUserError = new Error("API is down");
    const { res, setSession, errorHandler } = await callHandler({ createLocalUserError });

    expect(errorHandler.reportError).toHaveBeenCalledWith({ error: createLocalUserError, tags: { category: "auth0" } });
    expect(setSession).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(204);
  });

  it("registers nothing when the credentials are refused", async () => {
    const { res, sessionService, setSession } = await callHandler({
      signInResult: Err({ code: "invalid_credentials", message: "Wrong email or password", cause: { internal: "secret" } })
    });

    expect(sessionService.createLocalUser).not.toHaveBeenCalled();
    expect(setSession).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ code: "invalid_credentials", message: "Wrong email or password" });
  });

  async function callHandler(input: {
    signInResult?: Awaited<ReturnType<SessionService["signIn"]>>;
    createLocalUserError?: Error;
    isNewUser?: boolean;
    cookies?: Record<string, string>;
  }) {
    const session = Object.assign(new Session({ sub: "auth0|abc", email: "user@example.com" }), { accessToken: "at" });
    const sessionService = mock<SessionService>();
    sessionService.signIn.mockResolvedValue(input.signInResult ?? Ok(session));
    if (input.createLocalUserError) {
      sessionService.createLocalUser.mockRejectedValue(input.createLocalUserError);
    } else {
      sessionService.createLocalUser.mockResolvedValue({
        userSettings: { username: "user", subscribedToNewsletter: false },
        isNewUser: input.isNewUser ?? false
      });
    }
    const setSession = vi.fn().mockResolvedValue(undefined);
    const requestServices = mock<AppServices>({
      sessionService,
      logger: mock<LoggerService>(),
      setSession,
      captchaVerifier: mock<AppServices["captchaVerifier"]>({ verify: vi.fn().mockResolvedValue(Ok(undefined)) }),
      publicConfig: { NEXT_PUBLIC_TURNSTILE_ENABLED: false } as AppServices["publicConfig"],
      userTracker: mock<AppServices["userTracker"]>({ track: vi.fn() }),
      errorHandler: mock<AppServices["errorHandler"]>(),
      getSession: vi.fn().mockResolvedValue(null)
    });
    const req = mock<NextApiRequestWithServices>({
      method: "POST",
      body: { email: "user@example.com", password: "a-password", captchaToken: "tok" },
      [REQ_SERVICES_KEY]: requestServices
    });
    req.headers = {};
    req.query = {};
    req.cookies = input.cookies ?? {};
    const res = mock<NextApiResponse>({
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      end: vi.fn().mockReturnThis(),
      setHeader: vi.fn().mockReturnThis()
    });

    await handler(req, res);

    return { req, res, session, sessionService, setSession, errorHandler: requestServices.errorHandler };
  }
});
