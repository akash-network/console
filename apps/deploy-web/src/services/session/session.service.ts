import type { HttpClient } from "@akashnetwork/http-sdk";
import type { AxiosResponse } from "axios";
import type { Result } from "ts-results";
import { Err, Ok } from "ts-results";

import { SUPPORT_EMAIL } from "@src/config/ui.config";
import { Session } from "@src/lib/auth0";
import { BROWSER_ID_COOKIE_NAME } from "@src/lib/browser-id/browser-id-cookie";
import type { UserSettings } from "@src/types/user";
import { fromBase64Url } from "../../utils/encoding";

export class SessionService {
  readonly #externalHttpClient: HttpClient;
  readonly #consoleApiHttpClient: HttpClient;
  readonly #config: OauthConfig;

  constructor(externalHttpClient: HttpClient, consoleApiHttpClient: HttpClient, config: OauthConfig) {
    this.#externalHttpClient = externalHttpClient;
    this.#consoleApiHttpClient = consoleApiHttpClient;
    this.#config = config;
  }

  async signIn(input: { email: string; password: string }): Promise<Result<Session, { code: "invalid_credentials"; message: string; cause: unknown }>> {
    const oauthIssuerUrl = new URL(this.#config.ISSUER_BASE_URL);

    const tokenResponse = await this.#externalHttpClient.post(
      `${oauthIssuerUrl.origin}/oauth/token`,
      {
        grant_type: "http://auth0.com/oauth/grant-type/password-realm",
        username: input.email,
        password: input.password,
        client_id: this.#config.CLIENT_ID,
        client_secret: this.#config.CLIENT_SECRET,
        realm: "Username-Password-Authentication",
        scope: "openid profile email offline_access",
        audience: this.#config.AUDIENCE || undefined
      },
      {
        validateStatus: notServerError
      }
    );

    if (tokenResponse.status >= 400) {
      return Err({
        message: tokenResponse.data.error_description || "Authentication failed",
        code: "invalid_credentials",
        cause: extractResponseDetails(tokenResponse)
      });
    }

    const userInfoResponse = await this.#externalHttpClient.get(`${oauthIssuerUrl.origin}/userinfo`, {
      headers: {
        Authorization: `Bearer ${tokenResponse.data.access_token}`
      },
      validateStatus: notServerError
    });

    if (userInfoResponse.status >= 400) {
      return Err({
        message: userInfoResponse.data.error_description || "Authentication failed",
        code: "invalid_credentials",
        cause: extractResponseDetails(userInfoResponse)
      });
    }

    const { id_token, access_token, scope, expires_in, expires_at, refresh_token, ...remainder } = tokenResponse.data;
    const claims = getClaimsFromToken(id_token);
    const session = Object.assign(
      new Session(claims),
      {
        accessToken: tokenResponse.data.access_token,
        accessTokenScope: scope,
        accessTokenExpiresAt: Math.floor(Date.now() / 1000) + Number(expires_in),
        refreshToken: refresh_token,
        idToken: id_token
      },
      remainder
    );

    return Ok(session);
  }

  async signUp(input: {
    email: string;
    password: string;
    captchaToken?: string;
    testingClientToken?: string;
    timezone?: string;
    referralCode?: string;
    browserId?: string;
  }): Promise<
    Result<
      Session,
      | { code: "account_unavailable"; message: string; cause: unknown }
      | { code: "signup_failed"; message: string; cause: unknown }
      | { code: "captcha_verification_failed"; message: string; cause: unknown }
    >
  > {
    const signupResponse = await this.#consoleApiHttpClient.post(
      "/v1/auth/signup",
      {
        email: input.email,
        password: input.password,
        captchaToken: input.captchaToken
      },
      {
        headers: input.testingClientToken ? { "x-testing-client-token": input.testingClientToken } : undefined,
        validateStatus: acceptAnyStatus
      }
    );

    if (signupResponse.status >= 500) {
      return Err({
        message: "Signup is temporarily unavailable. Please try again in a moment.",
        code: "signup_failed",
        cause: extractResponseDetails(signupResponse)
      });
    }

    if (signupResponse.data?.code === "captcha_verification_failed") {
      return Err({
        message: signupResponse.data.message,
        code: "captcha_verification_failed",
        cause: extractResponseDetails(signupResponse)
      });
    }

    const isAccountUnavailable = signupResponse.status === 422;
    if (signupResponse.status >= 400 && !isAccountUnavailable) {
      return Err({
        message: signupResponse.data?.message || "Signup failed",
        code: "signup_failed",
        cause: extractResponseDetails(signupResponse)
      });
    }

    const result = await this.signIn({
      email: input.email,
      password: input.password
    });

    if (result.ok) {
      const session = result.val;
      const { userSettings } = await this.createLocalUser(result.val, {
        timezone: input.timezone,
        referralCode: input.referralCode,
        browserId: input.browserId
      });
      session.user = { ...session.user, nickname: userSettings.username };
      return Ok(session);
    }

    if (isAccountUnavailable) {
      return Err({
        message: ACCOUNT_UNAVAILABLE_FOR_PASSWORD_SIGNUP_MESSAGE,
        code: "account_unavailable",
        cause: extractResponseDetails(signupResponse)
      });
    }

    return Err({
      code: "signup_failed",
      message: result.val.message,
      cause: result.val
    });
  }

  async refreshAccessToken(
    refreshToken: string
  ): Promise<
    Result<
      RefreshedTokens,
      | { code: "invalid_grant"; message: string; cause: unknown }
      | { code: "rate_limited"; message: string; retryAfter: number; cause: unknown }
      | { code: "unknown"; message: string; cause: unknown }
    >
  > {
    const oauthIssuerUrl = new URL(this.#config.ISSUER_BASE_URL);

    const tokenResponse = await this.#externalHttpClient.post(
      `${oauthIssuerUrl.origin}/oauth/token`,
      {
        grant_type: "refresh_token",
        client_id: this.#config.CLIENT_ID,
        client_secret: this.#config.CLIENT_SECRET,
        refresh_token: refreshToken
      },
      {
        validateStatus: notServerError
      }
    );

    if (tokenResponse.status === 429) {
      return Err({
        code: "rate_limited",
        message: "Too many attempts. Please try again later.",
        retryAfter: retryAfterFromHeaders(tokenResponse.headers),
        cause: extractResponseDetails(tokenResponse)
      });
    }

    if (tokenResponse.status >= 400) {
      if (tokenResponse.data?.error === "invalid_grant") {
        return Err({
          code: "invalid_grant",
          message: tokenResponse.data.error_description || "Refresh token is no longer valid.",
          cause: extractResponseDetails(tokenResponse)
        });
      }
      return Err({
        code: "unknown",
        message: tokenResponse.data?.error_description || "Token refresh failed.",
        cause: extractResponseDetails(tokenResponse)
      });
    }

    const { access_token, id_token, scope, expires_in, refresh_token } = tokenResponse.data;
    if (!access_token || !Number.isFinite(Number(expires_in))) {
      return Err({
        code: "unknown",
        message: "Token refresh returned an incomplete response.",
        cause: extractResponseDetails(tokenResponse)
      });
    }

    return Ok({
      accessToken: access_token,
      accessTokenScope: scope,
      accessTokenExpiresAt: Math.floor(Date.now() / 1000) + Number(expires_in),
      refreshToken: refresh_token ?? refreshToken,
      idToken: id_token
    });
  }

  /**
   * This method calls idempotent API call to create a local user in the database.
   */
  async createLocalUser(
    session: Session,
    browser: { timezone?: string; referralCode?: string; browserId?: string } = {}
  ): Promise<{ userSettings: UserSettings; isNewUser: boolean }> {
    const user_metadata = session.user["https://console.akash.network/user_metadata"];
    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.accessToken}`,
      ...(browser.browserId ? { cookie: `${BROWSER_ID_COOKIE_NAME}=${encodeURIComponent(browser.browserId)}` } : {})
    };

    const response = await this.#consoleApiHttpClient.post<{ data: UserSettings; isNewUser: boolean }>(
      "/v1/register-user",
      {
        wantedUsername: session.user.nickname,
        subscribedToNewsletter: user_metadata?.subscribedToNewsletter === "true",
        timezone: browser.timezone,
        ...(browser.referralCode ? { referralCode: browser.referralCode } : {})
      },
      {
        headers
      }
    );

    return { userSettings: response.data.data, isNewUser: response.data.isNewUser };
  }

  async getLocalUserDetails(session: Session): Promise<UserSettings> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${session.accessToken}`
    };
    const response = await this.#consoleApiHttpClient.get<{ data: UserSettings }>("/v1/user/me", { headers });
    return response.data.data;
  }

  async startEmailCode(input: {
    email: string;
  }): Promise<
    Result<
      void,
      | { code: "invalid_email"; message: string; cause: unknown }
      | { code: "rate_limited"; message: string; retryAfter: number; cause: unknown }
      | { code: "action_refused"; message: string; cause: unknown }
      | { code: "unknown"; message: string; cause: unknown }
    >
  > {
    const oauthIssuerUrl = new URL(this.#config.ISSUER_BASE_URL);

    const response = await this.#externalHttpClient.post(
      `${oauthIssuerUrl.origin}/passwordless/start`,
      {
        client_id: this.#config.CLIENT_ID,
        client_secret: this.#config.CLIENT_SECRET,
        connection: "email",
        email: input.email,
        send: "code"
      },
      { validateStatus: notServerError }
    );

    if (response.status >= 200 && response.status < 300) {
      return Ok(undefined);
    }

    if (response.status === 429) {
      return Err({
        code: "rate_limited",
        message: "Too many attempts. Please try again later.",
        retryAfter: retryAfterFromHeaders(response.headers),
        cause: extractResponseDetails(response)
      });
    }

    if (response.status === 400 && response.data?.error === "bad.email") {
      return Err({
        code: "invalid_email",
        message: response.data.error_description || "Invalid email.",
        cause: extractResponseDetails(response)
      });
    }

    if (isAuth0ActionRefusal(response)) {
      return Err({ code: "action_refused", message: ACTION_REFUSED_MESSAGE, cause: extractResponseDetails(response) });
    }

    return Err({
      code: "unknown",
      message: response.data?.error_description || "Unable to send code.",
      cause: extractResponseDetails(response)
    });
  }

  async verifyEmailCode(input: {
    email: string;
    code: string;
  }): Promise<
    Result<
      Session,
      | { code: "invalid_code" | "expired_code"; message: string; cause: unknown }
      | { code: "rate_limited"; message: string; retryAfter: number; cause: unknown }
      | { code: "action_refused"; message: string; cause: unknown }
      | { code: "unknown"; message: string; cause: unknown }
    >
  > {
    const oauthIssuerUrl = new URL(this.#config.ISSUER_BASE_URL);

    const tokenResponse = await this.#externalHttpClient.post(
      `${oauthIssuerUrl.origin}/oauth/token`,
      {
        grant_type: "http://auth0.com/oauth/grant-type/passwordless/otp",
        client_id: this.#config.CLIENT_ID,
        client_secret: this.#config.CLIENT_SECRET,
        realm: "email",
        username: input.email,
        otp: input.code,
        scope: "openid profile email offline_access",
        audience: this.#config.AUDIENCE || undefined
      },
      { validateStatus: notServerError }
    );

    if (tokenResponse.status === 429) {
      return Err({
        code: "rate_limited",
        message: "Too many attempts. Please try again later.",
        retryAfter: retryAfterFromHeaders(tokenResponse.headers),
        cause: extractResponseDetails(tokenResponse)
      });
    }

    if (tokenResponse.status >= 400) {
      if (tokenResponse.data?.error === "invalid_grant") {
        return Err({
          code: isExpiredCodeRefusal(tokenResponse) ? "expired_code" : "invalid_code",
          message: tokenResponse.data.error_description,
          cause: extractResponseDetails(tokenResponse)
        });
      }
      if (isAuth0ActionRefusal(tokenResponse)) {
        return Err({ code: "action_refused", message: ACTION_REFUSED_MESSAGE, cause: extractResponseDetails(tokenResponse) });
      }
      return Err({
        code: "unknown",
        message: tokenResponse.data?.error_description || "Verification failed.",
        cause: extractResponseDetails(tokenResponse)
      });
    }

    const { id_token, access_token, scope, expires_in, expires_at, refresh_token, ...remainder } = tokenResponse.data;
    const claims = getClaimsFromToken(id_token);
    const session = Object.assign(
      new Session(claims),
      {
        accessToken: access_token,
        accessTokenScope: scope,
        accessTokenExpiresAt: Math.floor(Date.now() / 1000) + Number(expires_in),
        refreshToken: refresh_token,
        idToken: id_token
      },
      remainder
    );

    return Ok(session);
  }

  async sendPasswordResetEmail(input: {
    email: string;
  }): Promise<Result<void, { code: "too_many_requests"; message: string; retryAfter: number } | { code: "unknown"; message: string; cause: unknown }>> {
    const oauthIssuerUrl = new URL(this.#config.ISSUER_BASE_URL);

    const auth0Response = await this.#externalHttpClient.post(
      `${oauthIssuerUrl.origin}/dbconnections/change_password`,
      {
        client_id: this.#config.CLIENT_ID,
        email: input.email.trim(),
        connection: "Username-Password-Authentication"
      },
      {
        validateStatus: notServerError
      }
    );

    if (auth0Response.status === 429) {
      return Err({
        message: "Too many requests. Please try again later.",
        code: "too_many_requests",
        retryAfter: retryAfterFromHeaders(auth0Response.headers)
      });
    }

    if (auth0Response.status !== 200) {
      return Err({ message: "Cannot send password reset email.", code: "unknown", cause: extractResponseDetails(auth0Response) });
    }

    return Ok(undefined);
  }
}

export interface RefreshedTokens {
  accessToken: string;
  accessTokenScope?: string;
  accessTokenExpiresAt: number;
  /** The rotated refresh token, or the input one when Auth0 rotation is disabled and none is returned. */
  refreshToken: string;
  idToken?: string;
}

export interface OauthConfig {
  ISSUER_BASE_URL: string;
  CLIENT_ID: string;
  CLIENT_SECRET: string;
  AUDIENCE: string;
}

const ACTION_REFUSED_MESSAGE = `You can't create an account with this email. Use a different email, or contact ${SUPPORT_EMAIL} for help.`;

/** Must read the same whether the email is refused or already has an account. */
const ACCOUNT_UNAVAILABLE_FOR_PASSWORD_SIGNUP_MESSAGE = `You can't create an account with this email. If you already have an account, log in instead. Otherwise, use a different email or contact ${SUPPORT_EMAIL} for help.`;

/** Auth0 reports an Action refusal with the Action's admin-facing reason code as `error_description`, e.g. `action.domain_blacklist.domain_blocked_by_console`. */
function isAuth0ActionRefusal(response: AxiosResponse) {
  return response.data?.error === "extensibility_error";
}

/** Auth0 reports a wrong and an expired code under the same `invalid_grant` error, so only the description tells them apart. */
function isExpiredCodeRefusal(response: AxiosResponse) {
  return /expired/i.test(response.data?.error_description);
}

function notServerError(status: number) {
  return status >= 200 && status < 500;
}

/** Signup reports a failing API as a readable error, so a 5xx has to resolve like any other status instead of throwing. */
function acceptAnyStatus() {
  return true;
}

/** Auth0's `x-ratelimit-reset` is a Unix epoch timestamp; consumers want "seconds until retry". */
function retryAfterFromHeaders(headers: AxiosResponse["headers"]): number {
  const resetAt = parseInt(headers["x-ratelimit-reset"] || "0", 10);
  if (!Number.isFinite(resetAt) || resetAt <= 0) return 0;
  return Math.max(0, resetAt - Math.floor(Date.now() / 1000));
}

const IDENTITY_CLAIM_FILTER = new Set(["aud", "iss", "iat", "exp", "nbf", "nonce", "azp", "auth_time", "s_hash", "at_hash", "c_hash"]);
const decoder = new TextDecoder("utf-8");

function getClaimsFromToken(token: string) {
  const stringifiedClaims = decoder.decode(fromBase64Url(token.split(".").at(1) || ""));
  const claims = JSON.parse(stringifiedClaims, (key, value) => {
    if (IDENTITY_CLAIM_FILTER.has(key)) return undefined;
    return value;
  });
  return claims;
}

function extractResponseDetails(response: AxiosResponse) {
  return {
    url: response.config?.url,
    method: response.config?.method,
    status: response.status,
    data: response.data,
    headers: {
      "Content-Type": response.headers["content-type"],
      server: response.headers["server"]
    }
  };
}
