import { isIP } from "node:net";
import { singleton } from "tsyringe";

import { toBareHost } from "@src/lib/private-network/private-network";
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
    const host = toBareHost(new URL(hostUri).hostname);
    if (isIP(host)) return host;

    const addresses = await this.#dns.resolve4(host);
    return addresses.toSorted(compareIpv4Addresses)[0];
  }

  /** DB-IP Lite names a region but carries no ISO code for it, so `regionCode` stays null. */
  async getLocation(ip: string): Promise<IpLocation> {
    const record = await this.#database.lookup(ip);
    const country = record?.country;
    const latitude = record?.location?.latitude;
    const longitude = record?.location?.longitude;
    if (!country?.names?.en || !country.iso_code || typeof latitude !== "number" || typeof longitude !== "number") {
      throw new Error(`Could not get location for ip ${ip}: not found in the IP geolocation database`);
    }

    const region = record?.subdivisions?.[0];
    return {
      region: region?.names.en ?? null,
      regionCode: region?.iso_code ?? null,
      country: country.names.en,
      countryCode: country.iso_code,
      lat: latitude,
      lon: longitude
    };
  }
}

function compareIpv4Addresses(left: string, right: string): number {
  return ipv4ToNumber(left) - ipv4ToNumber(right);
}

function ipv4ToNumber(address: string): number {
  return address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}
