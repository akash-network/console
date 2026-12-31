import { addMinutes } from "date-fns";
import assert from "http-assert";
import createError from "http-errors";
import { randomBytes } from "node:crypto";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import { AuthService } from "@src/auth/services/auth.service";
import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import {
  type CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import { CLOUDFLARE_NO_DOMAINS_ERROR_CODE } from "@src/cloudflare/services/cloudflare-connection/cloudflare-connection.service";
import { type CloudflareGrant, CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import { TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { SECRET_UNREADABLE_ERROR_CODE } from "@src/secret/config/secret-at-rest.config";
import { type SecretBinding, SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";

const STATE_LIFETIME_MINUTES = 30;

export const CLOUDFLARE_AUTHORIZATION_EXPIRED_ERROR_CODE = "cloudflare_authorization_expired";

const StateSchema = z.object({ userId: z.string(), codeVerifier: z.string(), expiresAt: z.number() });
type State = z.infer<typeof StateSchema>;

/** Connects Cloudflare by having the owner authorize Console there, so no token passes through their hands. */
@singleton()
export class CloudflareAuthorizationService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareOauth: CloudflareOauthService,
    private readonly cloudflareClient: CloudflareClientService,
    private readonly cloudflareAccess: CloudflareAccessService,
    private readonly secretCipherService: SecretCipherService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly txService: TxService,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareAuthorizationService.name });
  }

  get isAvailable(): boolean {
    return this.cloudflareOauth.isConfigured;
  }

  async start(): Promise<string> {
    const organizationId = this.#assertCanConnect();
    const codeVerifier = randomBytes(32).toString("base64url");
    const state = await this.#sealState(organizationId, {
      userId: this.authService.currentUser.id,
      codeVerifier,
      expiresAt: addMinutes(new Date(), STATE_LIFETIME_MINUTES).getTime()
    });

    return this.cloudflareOauth.authorizeUrl({ state, codeVerifier });
  }

  /** Nothing can be updated after a first authorization until domains are chosen, because it reaches every domain of the account. */
  async complete({ code, state }: { code: string; state: string }): Promise<CloudflareConnectionOutput> {
    const organizationId = this.#assertCanConnect();
    const { codeVerifier } = await this.#openState(organizationId, state);
    const grant = await this.cloudflareOauth.exchangeCode({ code, codeVerifier });
    if (!grant) throw authorizationExpiredError();

    try {
      return await this.#save(organizationId, grant);
    } catch (error) {
      await this.#giveUpUnsaved(organizationId, grant);
      throw error;
    }
  }

  async #save(organizationId: string, grant: CloudflareGrant): Promise<CloudflareConnectionOutput> {
    const reachable = await this.cloudflareClient.listAllZones(grant.accessToken);
    if (!reachable.length) {
      throw createError(422, "This Cloudflare account has no active domains.", { errorCode: CLOUDFLARE_NO_DOMAINS_ERROR_CODE });
    }

    const { id: userId } = this.authService.currentUser;
    const connection = await this.txService.transaction(async () => {
      const organization = await this.organizationRepository.findOneByAndLock({ id: organizationId, deletedAt: null }, { strength: "no key update" });
      assert(organization, 404, "Organization not found");

      const replaced = await this.connectionRepository.lockByOrganization(organizationId);
      const zones = replaced ? reachable.filter(zone => isAmong(replaced.zones, zone)) : [];

      return await this.connectionRepository
        .accessibleBy(this.authService.ability, "create")
        .save({ organizationId, connectedByUserId: userId, zones, ...(await this.cloudflareAccess.sealGrant(organizationId, grant)) });
    });

    this.#logger.info({ event: "CLOUDFLARE_AUTHORIZED", organizationId, userId, zoneCount: connection.zones.length });

    return connection;
  }

  async #giveUpUnsaved(organizationId: string, { refreshToken }: CloudflareGrant): Promise<void> {
    try {
      await this.cloudflareOauth.revoke(refreshToken);
    } catch (error) {
      this.#logger.warn({ event: "CLOUDFLARE_AUTHORIZATION_NOT_REVOKED", organizationId, error });
    }
  }

  /** Starts with the organization, so the page Cloudflare returns to acts in it even if the browser shows another by then. */
  async #sealState(organizationId: string, state: State): Promise<string> {
    return `${organizationId}.${await this.secretCipherService.encrypt({ organizationId }, JSON.stringify(state), stateBindingOf(organizationId))}`;
  }

  /** Only who started it may complete it, or a link could connect someone else's Cloudflare account to this organization. */
  async #openState(organizationId: string, state: string): Promise<State> {
    const prefix = `${organizationId}.`;
    if (!state.startsWith(prefix)) throw authorizationExpiredError();

    const opened = await this.secretCipherService.decrypt({ organizationId }, state.slice(prefix.length), stateBindingOf(organizationId)).catch(error => {
      throw error?.errorCode === SECRET_UNREADABLE_ERROR_CODE ? authorizationExpiredError() : error;
    });
    const { userId, codeVerifier, expiresAt } = StateSchema.parse(JSON.parse(opened));
    if (userId !== this.authService.currentUser.id || expiresAt <= Date.now()) throw authorizationExpiredError();

    return { userId, codeVerifier, expiresAt };
  }

  #assertCanConnect(): string {
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;
    assert(organizationId, 404, "Organization not found");
    this.authService.throwUnlessCan("create", "CloudflareConnection", { organizationId });

    return organizationId;
  }
}

function isAmong(zones: CloudflareZone[], { id }: CloudflareZone): boolean {
  return zones.some(zone => zone.id === id);
}

function stateBindingOf(organizationId: string): SecretBinding {
  return { org: organizationId, purpose: "cloudflare_authorization_state" };
}

function authorizationExpiredError() {
  return createError(400, "This Cloudflare connection was started by someone else or too long ago. Start connecting again.", {
    errorCode: CLOUDFLARE_AUTHORIZATION_EXPIRED_ERROR_CODE
  });
}
