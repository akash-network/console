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
import { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { CLOUDFLARE_TOKEN_REFUSED_ERROR_CODE, CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";

export const CLOUDFLARE_NOT_CONNECTED_ERROR_CODE = "cloudflare_not_connected";
export const CLOUDFLARE_CONNECTION_REPLACED_ERROR_CODE = "cloudflare_connection_replaced";
export const CLOUDFLARE_NEEDS_RECONNECTING_ERROR_CODE = "cloudflare_needs_reconnecting";
export const CLOUDFLARE_DOMAIN_NOT_REACHABLE_ERROR_CODE = "cloudflare_domain_not_reachable";

type Reach = { connection: CloudflareConnectionOutput; token: string; zones: CloudflareZone[] };

/** Limits a connection to the domains its owner picks, since an authorization on Cloudflare covers whole accounts. */
@singleton()
export class CloudflareDomainsService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareAccess: CloudflareAccessService,
    private readonly cloudflareClient: CloudflareClientService,
    private readonly authService: AuthService,
    private readonly executionContextService: ExecutionContextService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareDomainsService.name });
  }

  async list(): Promise<string[]> {
    const { zones } = await this.#readReach("read");

    return zones.map(({ name }) => name).sort();
  }

  async choose(domains: string[]): Promise<CloudflareConnectionOutput> {
    const { connection, token, zones: reachable } = await this.#readReach("update");
    const chosen = reachable.filter(({ name }) => domains.includes(name));
    const zones = await findZonesWithDnsAccess(this.cloudflareClient, token, chosen);
    const refused = domains.filter(domain => !zones.some(({ name }) => name === domain));

    if (refused.length) {
      throw createError(422, `Cloudflare doesn't let Console update ${refused.join(", ")}.`, { errorCode: CLOUDFLARE_DOMAIN_NOT_REACHABLE_ERROR_CODE });
    }

    const saved = await this.connectionRepository
      .accessibleBy(this.authService.ability, "update")
      .updateBy({ id: connection.id }, { zones }, { returning: true });
    assert(saved, 409, "Cloudflare was connected again meanwhile. Choose the domains again.", { errorCode: CLOUDFLARE_CONNECTION_REPLACED_ERROR_CODE });

    this.#logger.info({
      event: "CLOUDFLARE_DOMAINS_CHOSEN",
      organizationId: connection.organizationId,
      userId: this.authService.currentUser.id,
      domains: zones.map(({ name }) => name)
    });

    return saved;
  }

  async #readReach(action: "read" | "update"): Promise<Reach> {
    const organizationId = this.executionContextService.get("ORGANIZATION_CONTEXT")?.organizationId;
    assert(organizationId, 404, "Organization not found");

    const connection = await this.connectionRepository.accessibleBy(this.authService.ability, action).findOneBy({ organizationId });
    assertConnected(connection);

    const token = await this.cloudflareAccess.openToken(connection);
    if (!token) throw needsReconnectingError();

    const zones = await this.cloudflareClient.listAllZones(token).catch(error => {
      throw error?.errorCode === CLOUDFLARE_TOKEN_REFUSED_ERROR_CODE ? needsReconnectingError() : error;
    });

    return { connection, token, zones };
  }
}

function assertConnected(connection: CloudflareConnectionOutput | undefined): asserts connection {
  assert(connection, 404, "Cloudflare isn't connected.", { errorCode: CLOUDFLARE_NOT_CONNECTED_ERROR_CODE });
}

function needsReconnectingError() {
  return createError(422, "Cloudflare no longer gives Console access. Connect it again.", { errorCode: CLOUDFLARE_NEEDS_RECONNECTING_ERROR_CODE });
}
