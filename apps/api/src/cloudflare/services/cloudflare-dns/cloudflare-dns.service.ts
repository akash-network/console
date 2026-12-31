import { inject, singleton } from "tsyringe";

import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import {
  type CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";

/** `fromLabels`: the first label of each host the deployment's own earlier leases had, the only targets that may be replaced. */
export type Repoint = { domain: string; fromLabels: readonly string[]; toHost: string };

export type RepointResult = "updated" | "not_connected" | "domain_not_connected" | "no_record" | "points_elsewhere";

@singleton()
export class CloudflareDnsService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly connectionRepository: CloudflareConnectionRepository,
    private readonly cloudflareClient: CloudflareClientService,
    private readonly cloudflareAccess: CloudflareAccessService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: CloudflareDnsService.name });
  }

  /** Those of the domains the organization's connection can still update, judged without opening its token. */
  async findUpdatable(organizationId: string, domains: string[]): Promise<Set<string>> {
    if (!domains.length) return new Set();

    const connection = await this.connectionRepository.findOneBy({ organizationId });
    if (!connection || connection.refusedAt || hasExpired(connection)) return new Set();

    return new Set(domains.filter(domain => findZoneOf(domain, connection.zones)));
  }

  /** Points a domain at a new host only while it still points at one of the given earlier hosts, so a record the owner changed is never touched. */
  async repoint(organizationId: string, { domain, fromLabels, toHost }: Repoint): Promise<RepointResult> {
    const connection = await this.connectionRepository.findOneBy({ organizationId });
    if (!connection || hasExpired(connection)) return "not_connected";

    const zone = findZoneOf(domain, connection.zones);
    if (!zone) return "domain_not_connected";

    const token = await this.cloudflareAccess.openToken(connection);
    if (!token) return "not_connected";

    const [record, ...others] = await this.cloudflareClient.findCnameRecords(token, zone.id, domain);
    if (!record || others.length) return "no_record";

    const target = record.content.toLowerCase();
    if (target === toHost) return "updated";
    if (!fromLabels.includes(target.split(".")[0])) return "points_elsewhere";

    await this.cloudflareClient.pointCnameRecord(token, zone.id, record, toHost);
    this.#logger.info({ event: "CLOUDFLARE_RECORD_UPDATED", organizationId, zoneId: zone.id, recordId: record.id, domain, from: target, to: toHost });

    return "updated";
  }
}

function hasExpired({ tokenExpiresAt }: CloudflareConnectionOutput): boolean {
  return !!tokenExpiresAt && tokenExpiresAt <= new Date();
}

/** The most specific of the zones connected at the time, so a zone the token gained later is never written to. */
function findZoneOf(domain: string, zones: CloudflareZone[]): CloudflareZone | undefined {
  return zones.filter(({ name }) => domain === name || domain.endsWith(`.${name}`)).sort((a, b) => b.name.length - a.name.length)[0];
}
