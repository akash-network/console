import { Sema } from "async-sema";
import { isIP } from "node:net";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { DnsResolverService } from "@src/services/dns-resolver/dns-resolver.service";
import { TimerService } from "@src/services/timer/timer.service";
import type { IpLocation } from "@src/types/provider-enrichment";

/** ip-api's free tier allows 45 requests a minute per client IP and bans clients that go over. */
export const MIN_IP_GEOLOCATION_SPACING_MS = 2_000;

const MAX_ERROR_BODY_LENGTH = 500;

const ipApiResponseSchema = z.object({
  status: z.string(),
  message: z.string().optional()
});

const ipApiLocationSchema = z.object({
  regionName: z.string(),
  region: z.string(),
  country: z.string(),
  countryCode: z.string(),
  lat: z.number(),
  lon: z.number()
});

@singleton()
export class IpGeolocationClient {
  readonly #dns: DnsResolverService;
  readonly #timer: TimerService;
  readonly #config: EnvConfig;
  readonly #lookupSlot = new Sema(1);

  constructor(dns: DnsResolverService, timer: TimerService, @inject(APP_CONFIG) config: EnvConfig) {
    this.#dns = dns;
    this.#timer = timer;
    this.#config = config;
  }

  /** Picks the lowest address so a host with several A records keeps one stable IP across checks. */
  async resolveIp(hostUri: string): Promise<string | undefined> {
    const { hostname } = new URL(hostUri);
    if (isIP(hostname)) return hostname;

    const addresses = await this.#dns.resolve4(hostname);
    return addresses.toSorted()[0];
  }

  async getLocation(ip: string): Promise<IpLocation> {
    await this.#lookupSlot.acquire();
    try {
      return await this.#fetchLocation(ip);
    } finally {
      await this.#timer.delay(MIN_IP_GEOLOCATION_SPACING_MS, undefined, { ref: false });
      this.#lookupSlot.release();
    }
  }

  async #fetchLocation(ip: string): Promise<IpLocation> {
    const response = await fetch(`${this.#config.IP_GEOLOCATION_API_URL}/${ip}`, {
      signal: AbortSignal.timeout(this.#config.PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) {
      const body = (await response.text()).slice(0, MAX_ERROR_BODY_LENGTH);
      throw new Error(`Could not get location for ip ${ip}. Request failed with status code ${response.status}: ${body}`);
    }

    const body: unknown = await response.json();
    const { status, message } = ipApiResponseSchema.parse(body);
    if (status !== "success") {
      throw new Error(`Could not get location for ip ${ip}: ${message ?? status}`);
    }

    const location = ipApiLocationSchema.parse(body);
    return {
      region: location.regionName,
      regionCode: location.region,
      country: location.country,
      countryCode: location.countryCode,
      lat: location.lat,
      lon: location.lon
    };
  }
}
