import { addMinutes } from "date-fns";
import { inject, singleton } from "tsyringe";

import {
  type CloudflareConnectionOutput,
  CloudflareConnectionRepository,
  type SealedCloudflareGrant
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { type CloudflareGrant, CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import { CloudflareRefusalNotifierService } from "@src/cloudflare/services/cloudflare-refusal-notifier/cloudflare-refusal-notifier.service";
import { TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { type SecretBinding, SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";

/** Leaves a token opened now enough time for every request it is opened for. */
const MIN_TOKEN_LIFETIME_MINUTES = 2;

/** Opens the token of a connection, first renewing an authorization whose access token has run out. */
@singleton()
export class CloudflareAccessService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareOauth: CloudflareOauthService,
    private readonly secretCipherService: SecretCipherService,
    private readonly txService: TxService,
    private readonly refusalNotifier: CloudflareRefusalNotifierService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareAccessService.name });
  }

  /** Undefined once Cloudflare no longer honors the connection, or another has replaced it, whose token isn't for the domains of this one. */
  async openToken(connection: CloudflareConnectionOutput): Promise<string | undefined> {
    if (connection.refusedAt || hasExpired(connection)) return undefined;
    if (isUsable(connection)) return await this.#open(connection.organizationId, connection.sealedToken);

    return await this.#renew(connection);
  }

  async sealGrant(organizationId: string, { accessToken, refreshToken, expiresAt }: CloudflareGrant): Promise<SealedCloudflareGrant> {
    return {
      sealedToken: await this.secretCipherService.encrypt({ organizationId }, accessToken, cloudflareTokenBindingOf(organizationId)),
      sealedRefreshToken: await this.secretCipherService.encrypt({ organizationId }, refreshToken, cloudflareRefreshTokenBindingOf(organizationId)),
      accessTokenExpiresAt: expiresAt
    };
  }

  /** Best effort: Console no longer holds the tokens either way, and the owner can also remove its access on Cloudflare. */
  async giveUp({ organizationId, sealedRefreshToken }: CloudflareConnectionOutput): Promise<void> {
    if (!sealedRefreshToken) return;

    try {
      const refreshToken = await this.secretCipherService.decrypt({ organizationId }, sealedRefreshToken, cloudflareRefreshTokenBindingOf(organizationId));
      await this.cloudflareOauth.revoke(refreshToken);
    } catch (error) {
      this.#logger.warn({ event: "CLOUDFLARE_AUTHORIZATION_NOT_REVOKED", organizationId, error });
    }
  }

  /** A refresh token may work only once, so renewals take turns on the row, and in a transaction of their own that no caller's rollback can undo. */
  async #renew({ id, organizationId }: CloudflareConnectionOutput): Promise<string | undefined> {
    return await this.txService.outsideTransaction(
      async () =>
        await this.txService.transaction(async () => {
          const connection = await this.connectionRepository.lockByOrganization(organizationId);
          if (connection?.id !== id || connection.refusedAt) return undefined;

          const { sealedToken, sealedRefreshToken } = connection;
          if (isUsable(connection) || !sealedRefreshToken) return await this.#open(organizationId, sealedToken);

          const refreshToken = await this.secretCipherService.decrypt({ organizationId }, sealedRefreshToken, cloudflareRefreshTokenBindingOf(organizationId));
          const grant = await this.cloudflareOauth.renew(refreshToken);

          if (!grant) {
            await this.connectionRepository.updateById(id, { refusedAt: new Date() });
            await this.refusalNotifier.notify(connection);
            this.#logger.warn({ event: "CLOUDFLARE_AUTHORIZATION_REFUSED", organizationId });
            return undefined;
          }

          await this.connectionRepository.updateById(id, await this.sealGrant(organizationId, grant));

          return grant.accessToken;
        })
    );
  }

  async #open(organizationId: string, sealedToken: string): Promise<string> {
    return await this.secretCipherService.decrypt({ organizationId }, sealedToken, cloudflareTokenBindingOf(organizationId));
  }
}

function isUsable({ accessTokenExpiresAt }: CloudflareConnectionOutput): boolean {
  return !accessTokenExpiresAt || accessTokenExpiresAt > addMinutes(new Date(), MIN_TOKEN_LIFETIME_MINUTES);
}

/** Only a pasted API token has an end that can't be renewed. */
export function hasExpired({ tokenExpiresAt }: CloudflareConnectionOutput): boolean {
  return !!tokenExpiresAt && tokenExpiresAt <= new Date();
}

/** Ties the sealed token to its organization and to this one use, so it opens nowhere else. */
export function cloudflareTokenBindingOf(organizationId: string): SecretBinding {
  return { org: organizationId, purpose: "cloudflare_token" };
}

export function cloudflareRefreshTokenBindingOf(organizationId: string): SecretBinding {
  return { org: organizationId, purpose: "cloudflare_refresh_token" };
}
