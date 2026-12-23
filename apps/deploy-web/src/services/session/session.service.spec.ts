import type { HttpClient } from "@akashnetwork/http-sdk";
import type { AxiosRequestConfig } from "axios";
import type { Result } from "ts-results";
import { describe, expect, it, vi } from "vitest";
import { mock, type MockProxy } from "vitest-mock-extended";

import { Session } from "@src/lib/auth0";
import type { UserSettings } from "@src/types/user";
import { type OauthConfig, SessionService } from "./session.service";

const USER_METADATA_KEY = "https://console.akash.network/user_metadata" as const;

describe(SessionService.name, () => {
  describe("signIn", () => {
    it("authenticates user and returns session", async () => {
      const tokenPayload = {
        sub: "auth0|user-123",
        nickname: "TokenUser",
        email: "user@example.com",
        email_verified: true,
        [USER_METADATA_KEY]: {
          subscribedToNewsletter: "true"
        }
      };
      const idToken = createIdToken(tokenPayload);
      const tokenResponse = {
        status: 200,
        data: {
          access_token: "access-token",
          refresh_token: "refresh-token",
          id_token: idToken,
          scope: "openid profile email offline_access",
          expires_in: 3_600,
          token_type: "Bearer"
        }
      };
      const userInfoResponse = {
        status: 200,
        data: {}
      };
      const { service, externalHttpClient, config } = setup();

      externalHttpClient.post.mockResolvedValueOnce(tokenResponse);
      externalHttpClient.get.mockResolvedValueOnce(userInfoResponse);

      const result = await service.signIn({ email: "user@example.com", password: "password123" });

      expect(result.ok).toBe(true);
      const session = expectOk(result);

      expect(externalHttpClient.post).toHaveBeenCalledWith(
        `${new URL(config.ISSUER_BASE_URL).origin}/oauth/token`,
        {
          grant_type: "http://auth0.com/oauth/grant-type/password-realm",
          username: "user@example.com",
          password: "password123",
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
          realm: "Username-Password-Authentication",
          scope: "openid profile email offline_access",
          audience: config.AUDIENCE
        },
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );

      expect(session.accessToken).toBe(tokenResponse.data.access_token);
      expect(session.refreshToken).toBe(tokenResponse.data.refresh_token);
      expect(session.user.nickname).toBe(tokenPayload.nickname);
      expect(session.user.email).toBe(tokenPayload.email);
      expect(session.user[USER_METADATA_KEY]).toEqual(tokenPayload[USER_METADATA_KEY]);
    });

    it("returns error when authentication fails", async () => {
      const { service, externalHttpClient, consoleApiHttpClient, config } = setup();

      externalHttpClient.post.mockResolvedValueOnce({
        status: 401,
        data: { error_description: "Invalid credentials" },
        headers: {}
      });

      const result = await service.signIn({ email: "user@example.com", password: "wrong-password" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toEqual(
        expect.objectContaining({
          message: "Invalid credentials",
          code: "invalid_credentials"
        })
      );
      expect(externalHttpClient.get).not.toHaveBeenCalled();
      expect(consoleApiHttpClient.get).not.toHaveBeenCalled();

      const tokenRequestUrl = `${new URL(config.ISSUER_BASE_URL).origin}/oauth/token`;
      expect(externalHttpClient.post).toHaveBeenCalledWith(
        tokenRequestUrl,
        expect.objectContaining({
          username: "user@example.com",
          password: "wrong-password"
        }),
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );
    });
  });

  describe("signUp", () => {
    it("returns error when signup fails", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: {
          message: "Password is too weak"
        },
        headers: {}
      });

      const result = await service.signUp({ email: "user@example.com", password: "weak" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toEqual(
        expect.objectContaining({
          message: "Password is too weak",
          code: "signup_failed"
        })
      );
      expect(consoleApiHttpClient.post).toHaveBeenCalledTimes(1);
      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(
        "/v1/auth/signup",
        {
          email: "user@example.com",
          password: "weak"
        },
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );
      expect(externalHttpClient.post).not.toHaveBeenCalled();
      expect(externalHttpClient.get).not.toHaveBeenCalled();
    });

    it("returns signup_failed instead of throwing when the console api is failing", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();

      consoleApiHttpClient.post.mockImplementationOnce(respectValidateStatus({ status: 500, data: { message: "Internal server error" }, headers: {} }));

      const result = await service.signUp({ email: "user@example.com", password: "StrongPassword123!" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toEqual(
        expect.objectContaining({
          message: "Signup is temporarily unavailable. Please try again in a moment.",
          code: "signup_failed"
        })
      );
      expect(externalHttpClient.post).not.toHaveBeenCalled();
    });

    it("sends the captcha token and the testing client token to the console api", async () => {
      const { service, consoleApiHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 400, data: { message: "Password is too weak" }, headers: {} });

      await service.signUp({ email: "user@example.com", password: "weak", captchaToken: "captcha-token", testingClientToken: "testing-client-token" });

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(
        "/v1/auth/signup",
        { email: "user@example.com", password: "weak", captchaToken: "captcha-token" },
        expect.objectContaining({ headers: { "x-testing-client-token": "testing-client-token" } })
      );
    });

    it("sends no testing client token header when none is given", async () => {
      const { service, consoleApiHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 400, data: { message: "Password is too weak" }, headers: {} });

      await service.signUp({ email: "user@example.com", password: "weak", captchaToken: "captcha-token" });

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(expect.any(String), expect.anything(), expect.objectContaining({ headers: undefined }));
    });

    it("returns captcha_verification_failed without signing in when the console api refuses the captcha", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { message: "Captcha verification failed. Please try again.", code: "captcha_verification_failed" },
        headers: {}
      });

      const result = await service.signUp({ email: "user@example.com", password: "StrongPassword123!", captchaToken: "captcha-token" });

      expect(expectErr(result)).toEqual(
        expect.objectContaining({
          message: "Captcha verification failed. Please try again.",
          code: "captcha_verification_failed"
        })
      );
      expect(externalHttpClient.post).not.toHaveBeenCalled();
    });

    it("returns signup_failed with a generic message when the console api rejects the signup without a body", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 400, data: undefined, headers: {} });

      const result = await service.signUp({ email: "user@example.com", password: "StrongPassword123!", captchaToken: "captcha-token" });

      expect(expectErr(result)).toEqual(expect.objectContaining({ message: "Signup failed", code: "signup_failed" }));
      expect(externalHttpClient.post).not.toHaveBeenCalled();
    });

    it("returns account_unavailable pointing to log in, another email or support when the email cannot be used and sign-in fails", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce(accountUnavailableSignupResponse());
      externalHttpClient.post.mockResolvedValueOnce({
        status: 403,
        data: { error: "invalid_grant", error_description: "Wrong email or password." },
        headers: {}
      });

      const result = await service.signUp({ email: "user@example.com", password: "Password123!" });

      expect(expectErr(result)).toEqual(
        expect.objectContaining({
          message:
            "You can't create an account with this email. If you already have an account, log in instead. Otherwise, use a different email or contact support@akash.network for help.",
          code: "account_unavailable"
        })
      );
      expect(consoleApiHttpClient.post).toHaveBeenCalledTimes(1);
      expect(externalHttpClient.post).toHaveBeenCalledTimes(1);
    });

    it("returns signup_failed with the sign-in message when the account is created but sign-in fails", async () => {
      const { service, consoleApiHttpClient, externalHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 204, data: undefined, headers: {} });
      externalHttpClient.post.mockResolvedValueOnce({
        status: 403,
        data: { error: "invalid_grant", error_description: "Wrong email or password." },
        headers: {}
      });

      const result = await service.signUp({ email: "user@example.com", password: "Password123!" });

      expect(expectErr(result).code).toBe("signup_failed");
    });

    it("returns the same error for a refused email as for an email that already has an account", async () => {
      const refusedEmail = setup();
      refusedEmail.consoleApiHttpClient.post.mockResolvedValueOnce(accountUnavailableSignupResponse());
      refusedEmail.externalHttpClient.post.mockResolvedValueOnce({
        status: 403,
        data: { error: "invalid_grant", error_description: "Wrong email or password." },
        headers: {}
      });
      const existingEmail = setup();
      existingEmail.consoleApiHttpClient.post.mockResolvedValueOnce(accountUnavailableSignupResponse());
      existingEmail.externalHttpClient.post.mockResolvedValueOnce({
        status: 401,
        data: { error: "unauthorized", error_description: "user is blocked" },
        headers: {}
      });

      const refusedResult = await refusedEmail.service.signUp({ email: "user@refused.example", password: "Password123!" });
      const existingResult = await existingEmail.service.signUp({ email: "user@example.com", password: "Password123!" });

      expect(expectErr(refusedResult)).toEqual(expectErr(existingResult));
      expect(refusedEmail.externalHttpClient.post).toHaveBeenCalledTimes(1);
      expect(existingEmail.externalHttpClient.post).toHaveBeenCalledTimes(1);
    });

    it("creates local user after successful signup", async () => {
      const email = "user@example.com";
      const password = "StrongPassword123!";
      const tokenPayload = {
        sub: "auth0|user-456",
        nickname: "TokenUser",
        email,
        email_verified: true,
        [USER_METADATA_KEY]: {
          subscribedToNewsletter: "true"
        }
      };
      const idToken = createIdToken(tokenPayload);
      const signupResponse = {
        status: 200,
        data: {},
        headers: {}
      };
      const tokenResponse = {
        status: 200,
        data: {
          access_token: "access-token",
          refresh_token: "refresh-token",
          id_token: idToken,
          scope: "openid profile email offline_access",
          expires_in: 3_600,
          token_type: "Bearer"
        },
        headers: {}
      };
      const userInfoResponse = {
        status: 200,
        data: {},
        headers: {}
      };
      const createdUser: UserSettings = {
        username: "registered-user",
        subscribedToNewsletter: true
      };

      const { service, externalHttpClient, consoleApiHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce(signupResponse);
      externalHttpClient.post.mockResolvedValueOnce(tokenResponse);
      externalHttpClient.get.mockResolvedValueOnce(userInfoResponse);
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: createdUser } });

      const result = await service.signUp({ email, password });

      expect(result.ok).toBe(true);
      const session = expectOk(result);

      expect(consoleApiHttpClient.post).toHaveBeenNthCalledWith(
        1,
        "/v1/auth/signup",
        {
          email,
          password
        },
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );

      expect(externalHttpClient.post).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining("/oauth/token"),
        expect.objectContaining({
          username: email,
          password
        }),
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );

      expect(consoleApiHttpClient.post).toHaveBeenNthCalledWith(
        2,
        "/v1/register-user",
        {
          wantedUsername: tokenPayload.nickname,
          subscribedToNewsletter: true
        },
        {
          headers: { Authorization: `Bearer ${tokenResponse.data.access_token}` }
        }
      );
      expect(consoleApiHttpClient.get).not.toHaveBeenCalled();

      expect(session.accessToken).toBe(tokenResponse.data.access_token);
      expect(session.user.email).toBe(email);
      expect(session.user.nickname).toBe(createdUser.username);
      expect(session.user[USER_METADATA_KEY]).toEqual(tokenPayload[USER_METADATA_KEY]);
    });

    it("hands the browser's timezone to the registration that follows a signup", async () => {
      const email = "user@example.com";
      const { service, externalHttpClient, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 200, data: {}, headers: {} });
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: { access_token: "access-token", id_token: createIdToken({ sub: "auth0|user-456", nickname: "TokenUser", email }), expires_in: 3_600 },
        headers: {}
      });
      externalHttpClient.get.mockResolvedValueOnce({ status: 200, data: {}, headers: {} });
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: { username: "registered-user" } } });

      await service.signUp({ email, password: "StrongPassword123!", timezone: "Asia/Tokyo" });

      expect(consoleApiHttpClient.post).toHaveBeenNthCalledWith(1, "/v1/auth/signup", { email, password: "StrongPassword123!" }, expect.anything());
      expect(consoleApiHttpClient.post).toHaveBeenNthCalledWith(2, "/v1/register-user", expect.objectContaining({ timezone: "Asia/Tokyo" }), expect.anything());
    });

    it("forwards the referral code to createLocalUser", async () => {
      const email = "user@example.com";
      const password = "StrongPassword123!";
      const tokenPayload = {
        sub: "auth0|user-456",
        nickname: "TokenUser",
        email,
        email_verified: true,
        [USER_METADATA_KEY]: { subscribedToNewsletter: "true" }
      };
      const idToken = createIdToken(tokenPayload);
      const createdUser: UserSettings = { username: "registered-user", subscribedToNewsletter: true };

      const { service, externalHttpClient, consoleApiHttpClient } = setup();

      consoleApiHttpClient.post.mockResolvedValueOnce({ status: 200, data: {}, headers: {} });
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: {
          access_token: "access-token",
          refresh_token: "refresh-token",
          id_token: idToken,
          scope: "openid profile email offline_access",
          expires_in: 3_600,
          token_type: "Bearer"
        },
        headers: {}
      });
      externalHttpClient.get.mockResolvedValueOnce({ status: 200, data: {}, headers: {} });
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: createdUser } });

      await service.signUp({ email, password, referralCode: "creator", browserId: "browser-1" });

      expect(consoleApiHttpClient.post).toHaveBeenNthCalledWith(2, "/v1/register-user", expect.objectContaining({ referralCode: "creator" }), {
        headers: expect.objectContaining({ cookie: "unleash-session-id=browser-1" })
      });
    });
  });

  describe("createLocalUser", () => {
    it("sends registration request with expected payload", async () => {
      const claims = {
        sub: "auth0|user-789",
        nickname: "PreferredName",
        email: "local@example.com",
        email_verified: true,
        [USER_METADATA_KEY]: {
          subscribedToNewsletter: "true"
        }
      };
      const session = new Session(claims);
      Object.assign(session, {
        accessToken: "local-access-token",
        user: { ...claims }
      });

      const expectedSettings: UserSettings = {
        username: "PreferredName",
        subscribedToNewsletter: true
      };

      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: expectedSettings, isNewUser: true } });

      const result = await service.createLocalUser(session);

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(
        "/v1/register-user",
        {
          wantedUsername: "PreferredName",
          subscribedToNewsletter: true
        },
        {
          headers: { Authorization: "Bearer local-access-token" }
        }
      );
      expect(result).toEqual({ userSettings: expectedSettings, isNewUser: true });
    });

    it("sends the browser id as the cookie the API reads it from", async () => {
      const claims = { sub: "auth0|user-789", nickname: "PreferredName", email: "local@example.com", email_verified: true };
      const session = new Session(claims);
      Object.assign(session, { accessToken: "local-access-token", user: { ...claims } });
      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: { username: "PreferredName" }, isNewUser: false } });

      await service.createLocalUser(session, { browserId: "3f2b1c9a; other=1" });

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith("/v1/register-user", expect.anything(), {
        headers: { Authorization: "Bearer local-access-token", cookie: "unleash-session-id=3f2b1c9a%3B%20other%3D1" }
      });
    });

    it("sends the browser's timezone with the registration", async () => {
      const claims = { sub: "auth0|user-789", nickname: "PreferredName", email: "local@example.com", email_verified: true };
      const session = new Session(claims);
      Object.assign(session, { accessToken: "local-access-token", user: { ...claims } });
      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({ data: { data: { username: "PreferredName" }, isNewUser: false } });

      await service.createLocalUser(session, { timezone: "Europe/Paris" });

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(
        "/v1/register-user",
        expect.objectContaining({ wantedUsername: "PreferredName", subscribedToNewsletter: false, timezone: "Europe/Paris" }),
        expect.anything()
      );
    });

    it("adds the referral code to the request body when provided", async () => {
      const claims = {
        sub: "auth0|user-789",
        nickname: "PreferredName",
        email: "local@example.com",
        email_verified: true,
        [USER_METADATA_KEY]: { subscribedToNewsletter: "true" }
      };
      const session = new Session(claims);
      Object.assign(session, { accessToken: "local-access-token", user: { ...claims } });

      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({
        data: { data: { username: "PreferredName", subscribedToNewsletter: true }, isNewUser: true }
      });

      await service.createLocalUser(session, { referralCode: "creator" });

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith("/v1/register-user", expect.objectContaining({ referralCode: "creator" }), expect.anything());
    });

    it("omits the referral code from the request body when absent", async () => {
      const claims = {
        sub: "auth0|user-789",
        nickname: "PreferredName",
        email: "local@example.com",
        email_verified: true,
        [USER_METADATA_KEY]: { subscribedToNewsletter: "true" }
      };
      const session = new Session(claims);
      Object.assign(session, { accessToken: "local-access-token", user: { ...claims } });

      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.post.mockResolvedValueOnce({
        data: { data: { username: "PreferredName", subscribedToNewsletter: true }, isNewUser: true }
      });

      await service.createLocalUser(session);

      expect(consoleApiHttpClient.post).toHaveBeenCalledWith(
        "/v1/register-user",
        expect.not.objectContaining({ referralCode: expect.anything() }),
        expect.anything()
      );
    });
  });

  describe("startEmailCode", () => {
    it("returns ok on 200 from Auth0", async () => {
      const { service, externalHttpClient, config } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: { _id: "abc", email: "user@example.com" },
        headers: {}
      });

      const result = await service.startEmailCode({ email: "user@example.com" });

      expect(result.ok).toBe(true);
      expect(externalHttpClient.post).toHaveBeenCalledWith(
        `${new URL(config.ISSUER_BASE_URL).origin}/passwordless/start`,
        expect.objectContaining({
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
          connection: "email",
          email: "user@example.com",
          send: "code"
        }),
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );
    });

    it("maps bad.email 400 to invalid_email", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { error: "bad.email", error_description: "Invalid email" },
        headers: {}
      });

      const result = await service.startEmailCode({ email: "x" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "invalid_email" });
    });

    it("maps 429 to rate_limited with retryAfter from x-ratelimit-reset", async () => {
      const { service, externalHttpClient } = setup();
      const nowSec = 1_700_000_000;
      vi.spyOn(Date, "now").mockReturnValue(nowSec * 1000);
      externalHttpClient.post.mockResolvedValueOnce({
        status: 429,
        data: {},
        headers: { "x-ratelimit-reset": String(nowSec + 42) }
      });

      const result = await service.startEmailCode({ email: "user@example.com" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "rate_limited", retryAfter: 42 });
    });

    it("replaces an auth0 action refusal's reason code with a generic message", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { error: "extensibility_error", error_description: "action.domain_blacklist.domain_blocked_by_console" },
        headers: {}
      });

      const result = await service.startEmailCode({ email: "user@blocked.example" });

      const error = expectErr(result);
      expect(error).toMatchObject({
        code: "action_refused",
        message: "You can't create an account with this email. Use a different email, or contact support@akash.network for help."
      });
    });

    it("maps other 4xx/5xx to unknown", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 500,
        data: {},
        headers: {}
      });

      const result = await service.startEmailCode({ email: "user@example.com" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "unknown" });
    });
  });

  describe("verifyEmailCode", () => {
    it("returns ok with session on 200 from Auth0", async () => {
      const tokenPayload = {
        sub: "auth0|email|abc",
        email: "user@example.com",
        email_verified: true,
        nickname: "user"
      };
      const idToken = createIdToken(tokenPayload);
      const { service, externalHttpClient, config } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: {
          id_token: idToken,
          access_token: "at",
          expires_in: 3600,
          scope: "openid profile email",
          refresh_token: "rt"
        },
        headers: {}
      });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "123456" });

      expect(result.ok).toBe(true);
      expect(externalHttpClient.post).toHaveBeenCalledWith(
        `${new URL(config.ISSUER_BASE_URL).origin}/oauth/token`,
        expect.objectContaining({
          grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
          realm: "email",
          username: "user@example.com",
          otp: "123456"
        }),
        expect.objectContaining({ validateStatus: expect.any(Function) })
      );
      const session = expectOk(result);
      expect(session.accessToken).toBe("at");
      expect(session.user.email).toBe("user@example.com");
    });

    it("maps invalid_grant + 'Wrong otp' to invalid_code", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { error: "invalid_grant", error_description: "Wrong email or verification code." },
        headers: {}
      });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "000000" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "invalid_code" });
    });

    it("maps invalid_grant for a code that ran out to expired_code", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 403,
        data: { error: "invalid_grant", error_description: "The verification code has expired. Please try to login again." },
        headers: {}
      });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "123456" });

      const error = expectErr(result);
      expect(error).toMatchObject({ code: "expired_code", message: "The verification code has expired. Please try to login again." });
    });

    it("maps invalid_grant without a description to invalid_code", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({ status: 403, data: { error: "invalid_grant" }, headers: {} });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "123456" });

      const error = expectErr(result);
      expect(error).toMatchObject({ code: "invalid_code" });
    });

    it("maps 429 to rate_limited with retryAfter", async () => {
      const { service, externalHttpClient } = setup();
      const nowSec = 1_700_000_000;
      vi.spyOn(Date, "now").mockReturnValue(nowSec * 1000);
      externalHttpClient.post.mockResolvedValueOnce({
        status: 429,
        data: {},
        headers: { "x-ratelimit-reset": String(nowSec + 30) }
      });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "123456" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "rate_limited", retryAfter: 30 });
    });

    it("replaces an auth0 action refusal's reason code with a generic message", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { error: "extensibility_error", error_description: "action.domain_blacklist.domain_blocked_by_console" },
        headers: {}
      });

      const result = await service.verifyEmailCode({ email: "user@blocked.example", code: "123456" });

      const error = expectErr(result);
      expect(error).toMatchObject({
        code: "action_refused",
        message: "You can't create an account with this email. Use a different email, or contact support@akash.network for help."
      });
    });

    it("maps other failures to unknown", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 500,
        data: {},
        headers: {}
      });

      const result = await service.verifyEmailCode({ email: "user@example.com", code: "123456" });

      expect(result.ok).toBe(false);
      const error = expectErr(result);
      expect(error).toMatchObject({ code: "unknown" });
    });
  });

  describe("getLocalUserDetails", () => {
    it("returns user settings from console api", async () => {
      const claims = {
        sub: "auth0|user-101",
        nickname: "ExistingUser",
        email: "existing@example.com",
        email_verified: true,
        [USER_METADATA_KEY]: {}
      };
      const session = new Session(claims);
      Object.assign(session, {
        accessToken: "details-access-token",
        user: { ...claims }
      });

      const userSettings: UserSettings = {
        username: "ExistingUser",
        subscribedToNewsletter: false
      };

      const { service, consoleApiHttpClient } = setup();
      consoleApiHttpClient.get.mockResolvedValueOnce({ data: { data: userSettings } });

      const result = await service.getLocalUserDetails(session);

      expect(consoleApiHttpClient.get).toHaveBeenCalledWith("/v1/user/me", {
        headers: { Authorization: "Bearer details-access-token" }
      });
      expect(result).toEqual(userSettings);
    });
  });

  describe("refreshAccessToken", () => {
    it("exchanges the refresh token and returns the rotated tokens", async () => {
      const { service, externalHttpClient, config } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: {
          access_token: "new-access-token",
          refresh_token: "rotated-refresh-token",
          id_token: "new-id-token",
          scope: "openid profile email offline_access",
          expires_in: 3_600,
          token_type: "Bearer"
        }
      });

      const result = await service.refreshAccessToken("old-refresh-token");

      expect(externalHttpClient.post).toHaveBeenCalledWith(
        `${new URL(config.ISSUER_BASE_URL).origin}/oauth/token`,
        {
          grant_type: "refresh_token",
          client_id: config.CLIENT_ID,
          client_secret: config.CLIENT_SECRET,
          refresh_token: "old-refresh-token"
        },
        { validateStatus: expect.any(Function) }
      );
      const tokens = expectOk(result);
      expect(tokens.accessToken).toBe("new-access-token");
      expect(tokens.refreshToken).toBe("rotated-refresh-token");
      expect(tokens.idToken).toBe("new-id-token");
      expect(tokens.accessTokenExpiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it("keeps the input refresh token when Auth0 does not rotate", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: {
          access_token: "new-access-token",
          expires_in: 3_600
        }
      });

      const result = await service.refreshAccessToken("stable-refresh-token");

      expect(expectOk(result).refreshToken).toBe("stable-refresh-token");
    });

    it("returns invalid_grant when the refresh token is revoked or reused", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 403,
        data: { error: "invalid_grant", error_description: "Unknown or invalid refresh token." },
        config: {},
        headers: {}
      });

      const result = await service.refreshAccessToken("revoked-refresh-token");

      const error = expectErr(result);
      expect(error.code).toBe("invalid_grant");
    });

    it("returns rate_limited with a retry delay on 429", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 429,
        data: {},
        config: {},
        headers: { "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 30) }
      });

      const result = await service.refreshAccessToken("refresh-token");

      const error = expectErr(result) as { code: string; retryAfter: number };
      expect(error.code).toBe("rate_limited");
      expect(error.retryAfter).toBeGreaterThan(0);
    });

    it("returns unknown on other client errors", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 400,
        data: { error: "invalid_request" },
        config: {},
        headers: {}
      });

      const result = await service.refreshAccessToken("refresh-token");

      expect(expectErr(result).code).toBe("unknown");
    });

    it("returns unknown when the response is missing token fields", async () => {
      const { service, externalHttpClient } = setup();
      externalHttpClient.post.mockResolvedValueOnce({
        status: 200,
        data: { token_type: "Bearer" },
        config: {},
        headers: {}
      });

      const result = await service.refreshAccessToken("refresh-token");

      expect(expectErr(result).code).toBe("unknown");
    });
  });

  function setup(input?: { externalHttpClient?: MockProxy<HttpClient>; consoleApiHttpClient?: MockProxy<HttpClient>; config?: OauthConfig }) {
    const externalHttpClient = input?.externalHttpClient ?? createHttpClientMock();
    const consoleApiHttpClient = input?.consoleApiHttpClient ?? createHttpClientMock();
    const config =
      input?.config ??
      ({
        ISSUER_BASE_URL: "https://auth.example.com",
        CLIENT_ID: "client-id",
        CLIENT_SECRET: "client-secret",
        AUDIENCE: "https://api.example.com"
      } satisfies OauthConfig);

    const service = new SessionService(externalHttpClient, consoleApiHttpClient, config);

    return { service, externalHttpClient, consoleApiHttpClient, config };
  }
});

function createHttpClientMock(): MockProxy<HttpClient> {
  return mock<HttpClient>({
    post: vi.fn(),
    get: vi.fn()
  } as unknown as HttpClient);
}

/**
 * Axios rejects rather than resolves when `validateStatus` refuses a status, so a mock that always resolves
 * cannot tell a tolerated status from a rejected one. This reproduces that branch.
 */
function respectValidateStatus(response: { status: number; data: unknown; headers: Record<string, string> }) {
  return async (_url: string, _data?: unknown, config?: AxiosRequestConfig) => {
    if (config?.validateStatus && !config.validateStatus(response.status)) {
      throw Object.assign(new Error(`Request failed with status code ${response.status}`), { response });
    }
    return response;
  };
}

function createIdToken(payload: Record<string, unknown>) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

function expectOk<T, E>(result: Result<T, E>): T {
  if (!result.ok) {
    throw new Error("Expected Ok result but received Err");
  }
  return result.val;
}

function expectErr<T, E>(result: Result<T, E>): E {
  if (result.ok) {
    throw new Error("Expected Err result but received Ok");
  }
  return result.val;
}

function accountUnavailableSignupResponse() {
  return {
    status: 422,
    data: { message: "You can't create an account with this email. Use a different email, or contact support@akash.network for help." },
    headers: {}
  };
}
