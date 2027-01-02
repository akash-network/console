import assert from "http-assert";
import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { AuthService } from "@src/auth/services/auth.service";
import { findZonesWithDnsAccess } from "@src/cloudflare/lib/zones-with-dns-access/zones-with-dns-access";
import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import {
  type CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAccessService, cloudflareTokenBindingOf } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import { TxService } from "@src/core";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";

export const CLOUDFLARE_NO_DOMAINS_ERROR_CODE = "cloudflare_no_domains";

@singleton()
export class CloudflareConnectionService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareClient: CloudflareClientService,
    private readonly cloudflareAccess: CloudflareAccessService,
    private readonly secretCipherService: SecretCipherService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly txService: TxService,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareConnectionService.name });
  }

  async find(): Promise<CloudflareConnectionOutput | undefined> {
    return await this.connectionRepository.accessibleBy(this.authService.ability, "read").findOneBy({ organizationId: this.#organizationId });
  }

  /** The caller's right to connect is checked before the token is sent anywhere, and the organization is locked to store it, so one being deleted keeps neither token nor key. */
  async connect(token: string): Promise<CloudflareConnectionOutput> {
    const organizationId = this.#organizationId;
    this.authService.throwUnlessCan("create", "CloudflareConnection", { organizationId });

    const { expiresAt, zones: reachableZones } = await this.cloudflareClient.readAccess(token);
    const zones = await this.#keepZonesWithDnsAccess(token, reachableZones);
    const { id: userId } = this.authService.currentUser;
    const { connection, replaced } = await this.txService.transaction(async () => {
      const organization = await this.organizationRepository.findOneByAndLock({ id: organizationId, deletedAt: null }, { strength: "no key update" });
      assert(organization, 404, "Organization not found");

      const replaced = await this.connectionRepository.lockByOrganization(organizationId);
      const connection = await this.connectionRepository.accessibleBy(this.authService.ability, "create").save({
        organizationId,
        connectedByUserId: userId,
        sealedToken: await this.secretCipherService.encrypt({ organizationId }, token, cloudflareTokenBindingOf(organizationId)),
        zones,
        tokenExpiresAt: expiresAt
      });

      return { connection, replaced };
    });
    if (replaced) await this.cloudflareAccess.giveUp(replaced);

    this.#logger.info({ event: "CLOUDFLARE_CONNECTED", organizationId, userId, zoneCount: zones.length, tokenExpiresAt: expiresAt });

    return connection;
  }

  async disconnect(): Promise<void> {
    const organizationId = this.#organizationId;
    const removed = await this.connectionRepository.accessibleBy(this.authService.ability, "delete").deleteBy({ organizationId }, { returning: true });
    if (removed) await this.cloudflareAccess.giveUp(removed);

    this.#logger.info({ event: "CLOUDFLARE_DISCONNECTED", organizationId, userId: this.authService.currentUser.id });
  }

  async #keepZonesWithDnsAccess(token: string, zones: CloudflareZone[]): Promise<CloudflareZone[]> {
    const zonesWithDnsAccess = await findZonesWithDnsAccess(this.cloudflareClient, token, zones);

    if (zonesWithDnsAccess.length === 0) {
      throw createError(422, "This token has no access to the DNS records of any domain. Give it Zone Read and DNS Edit on your domains.", {
        errorCode: CLOUDFLARE_NO_DOMAINS_ERROR_CODE
      });
    }

    return zonesWithDnsAccess;
  }

  get #organizationId(): string {
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;
    assert(organizationId, 404, "Organization not found");

    return organizationId;
  }
}
