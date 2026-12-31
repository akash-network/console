import createError from "http-errors";
import { createHash } from "node:crypto";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import { type CloudflareConfig, InjectCloudflareConfig } from "@src/cloudflare/providers/config.provider";
import { CLOUDFLARE_UNAVAILABLE_ERROR_CODE } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { DeploymentConfigService } from "@src/deployment/services/deployment-config/deployment-config.service";

const OAUTH_URL = "https://dash.cloudflare.com/oauth2";
const REQUEST_TIMEOUT_MS = 10_000;
const SCOPES = ["zone.read", "dns.read", "dns.write", "offline_access"];
/** Registered with Cloudflare, which sends the browser back to exactly this address. */
const CALLBACK_PATH = "/organization/cloudflare/callback";

export const CLOUDFLARE_NOT_CONFIGURED_ERROR_CODE = "cloudflare_authorization_not_configured";

const GrantSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), expires_in: z.number().positive() });
const RefusalSchema = z.object({ error: z.string() });

/** What Cloudflare gives for an authorization: a short-lived access token and the refresh token that gets the next one. */
export type CloudflareGrant = { accessToken: string; refreshToken: string; expiresAt: Date };

type OauthRequest = { operation: string; path: "/token" | "/revoke"; body: Record<string, string> };

/** Every call Console makes as the app its owners authorize on Cloudflare. No code, token, secret or Cloudflare answer is logged or passed on. */
@singleton()
export class CloudflareOauthService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    @InjectCloudflareConfig() private readonly config: CloudflareConfig,
    private readonly deploymentConfig: DeploymentConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareOauthService.name });
  }

  get isConfigured(): boolean {
    return !!this.config.CLOUDFLARE_OAUTH_CLIENT_ID && !!this.config.CLOUDFLARE_OAUTH_CLIENT_SECRET;
  }

  authorizeUrl({ state, codeVerifier }: { state: string; codeVerifier: string }): string {
    const url = new URL(`${OAUTH_URL}/auth`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.#credentials.clientId,
      redirect_uri: this.#redirectUri,
      scope: SCOPES.join(" "),
      state,
      code_challenge: createHash("sha256").update(codeVerifier).digest("base64url"),
      code_challenge_method: "S256"
    }).toString();

    return url.toString();
  }

  /** Undefined when Cloudflare refuses the code, which works once and only for a few minutes. */
  async exchangeCode({ code, codeVerifier }: { code: string; codeVerifier: string }): Promise<CloudflareGrant | undefined> {
    return await this.#requestGrant({
      operation: "exchange_code",
      path: "/token",
      body: { grant_type: "authorization_code", code, redirect_uri: this.#redirectUri, code_verifier: codeVerifier }
    });
  }

  /** Undefined once Cloudflare no longer honors the authorization. Each refresh token may work only once, so the returned one has to be kept. */
  async renew(refreshToken: string): Promise<CloudflareGrant | undefined> {
    return await this.#requestGrant({ operation: "renew", path: "/token", body: { grant_type: "refresh_token", refresh_token: refreshToken } }, refreshToken);
  }

  async revoke(refreshToken: string): Promise<void> {
    const request: OauthRequest = { operation: "revoke", path: "/revoke", body: { token: refreshToken, token_type_hint: "refresh_token" } };
    const response = await this.#request(request);
    await response.body?.cancel();

    if (!response.ok) throw this.#unavailable(request, { reason: "failed", status: response.status });
  }

  /** Only `invalid_grant` is about the owner's authorization; any other refusal means this app is set up wrong and must not cost owners their connection. */
  async #requestGrant(request: OauthRequest, currentRefreshToken?: string): Promise<CloudflareGrant | undefined> {
    const response = await this.#request(request);
    const answer: unknown = await response.json().catch(() => undefined);

    if (!response.ok) {
      if (RefusalSchema.safeParse(answer).data?.error === "invalid_grant") return undefined;
      throw this.#unavailable(request, { reason: "refused", status: response.status });
    }

    const { data: grant } = GrantSchema.safeParse(answer);
    const refreshToken = grant?.refresh_token ?? currentRefreshToken;

    if (!grant || !refreshToken) throw this.#unavailable(request, { reason: "unexpected_answer", status: response.status });

    return { accessToken: grant.access_token, refreshToken, expiresAt: new Date(Date.now() + grant.expires_in * 1000) };
  }

  async #request(request: OauthRequest): Promise<Response> {
    const { clientId, clientSecret } = this.#credentials;

    return await fetch(`${OAUTH_URL}${request.path}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`
      },
      body: new URLSearchParams(request.body),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }).catch(() => {
      throw this.#unavailable(request, { reason: "unreachable" });
    });
  }

  get #redirectUri(): string {
    return new URL(CALLBACK_PATH, this.deploymentConfig.get("DEPLOY_WEB_BASE_URL")).toString();
  }

  get #credentials(): { clientId: string; clientSecret: string } {
    const { CLOUDFLARE_OAUTH_CLIENT_ID: clientId, CLOUDFLARE_OAUTH_CLIENT_SECRET: clientSecret } = this.config;

    if (!clientId || !clientSecret) {
      throw createError(503, "Authorizing on Cloudflare isn't available here. Connect with an API token instead.", {
        errorCode: CLOUDFLARE_NOT_CONFIGURED_ERROR_CODE
      });
    }

    return { clientId, clientSecret };
  }

  #unavailable({ operation }: OauthRequest, details: { reason: string; status?: number }) {
    this.#logger.warn({ event: "CLOUDFLARE_OAUTH_REQUEST_FAILED", operation, ...details });

    return createError(503, "Cloudflare didn't answer as expected. Try again in a few minutes.", { errorCode: CLOUDFLARE_UNAVAILABLE_ERROR_CODE });
  }
}
