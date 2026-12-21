import { isIP } from "node:net";
import { singleton } from "tsyringe";

import { DnsResolverService } from "@src/services/dns-resolver/dns-resolver.service";
import { IpGeolocationDatabaseService } from "@src/services/ip-geolocation-database/ip-geolocation-database.service";
import type { IpLocation } from "@src/types/provider-enrichment";

@singleton()
export class IpGeolocationClient {
  readonly #dns: DnsResolverService;
  readonly #database: IpGeolocationDatabaseService;

  constructor(dns: DnsResolverService, database: IpGeolocationDatabaseService) {
    this.#dns = dns;
    this.#database = database;
  }

  /** Picks the lowest address so a host with several A records keeps one stable IP across checks. */
  async resolveIp(hostUri: string): Promise<string | undefined> {
    const { hostname } = new URL(hostUri);
    if (isIP(hostname)) return hostname;

    const addresses = await this.#dns.resolve4(hostname);
    return addresses.toSorted()[0];
  }

  /** DB-IP Lite names a region but carries no ISO code for it, so `regionCode` stays null. */
  async getLocation(ip: string): Promise<IpLocation> {
    const record = await this.#database.lookup(ip);
    if (!record?.country || !record.location) {
      throw new Error(`Could not get location for ip ${ip}: not found in the IP geolocation database`);
    }

    const region = record.subdivisions?.[0];
    return {
      region: region?.names.en ?? null,
      regionCode: region?.iso_code ?? null,
      country: record.country.names.en,
      countryCode: record.country.iso_code,
      lat: record.location.latitude,
      lon: record.location.longitude
    };
  }
}
