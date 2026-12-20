import nock from "nock";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/providers/app-config.provider";
import type { DnsResolverService } from "@src/services/dns-resolver/dns-resolver.service";
import type { TimerService } from "@src/services/timer/timer.service";
import { IpGeolocationClient, MIN_IP_GEOLOCATION_SPACING_MS } from "./ip-geolocation-client.service";

const GEOLOCATION_API = "http://geo.test";

describe(IpGeolocationClient.name, () => {
  beforeAll(() => {
    nock.disableNetConnect();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
  });

  describe("resolveIp", () => {
    it("returns the host of a provider registered by ip without resolving it", async () => {
      const { client, dns } = setup();

      await expect(client.resolveIp("https://203.0.113.10:8443")).resolves.toBe("203.0.113.10");
      expect(dns.resolve4).not.toHaveBeenCalled();
    });

    it("returns the lowest ipv4 address the host name resolves to", async () => {
      const { client, dns } = setup();
      dns.resolve4.mockResolvedValue(["203.0.113.20", "198.51.100.7", "203.0.113.3"]);

      await expect(client.resolveIp("https://provider.test:8443")).resolves.toBe("198.51.100.7");
      expect(dns.resolve4).toHaveBeenCalledWith("provider.test");
    });

    it("returns undefined when the host name has no ipv4 address", async () => {
      const { client, dns } = setup();
      dns.resolve4.mockResolvedValue([]);

      await expect(client.resolveIp("https://provider.test:8443")).resolves.toBeUndefined();
    });

    it("passes a resolution failure through", async () => {
      const { client, dns } = setup();
      const error = Object.assign(new Error("queryA ENOTFOUND provider.test"), { code: "ENOTFOUND" });
      dns.resolve4.mockRejectedValue(error);

      await expect(client.resolveIp("https://provider.test:8443")).rejects.toBe(error);
    });
  });

  describe("getLocation", () => {
    it("maps the location ip-api reports for the ip", async () => {
      const { client } = setup();
      nock(GEOLOCATION_API)
        .get("/json/203.0.113.10")
        .reply(200, { status: "success", regionName: "Ontario", region: "ON", country: "Canada", countryCode: "CA", lat: 43.6532, lon: -79.3832 });

      await expect(client.getLocation("203.0.113.10")).resolves.toEqual({
        region: "Ontario",
        regionCode: "ON",
        country: "Canada",
        countryCode: "CA",
        lat: 43.6532,
        lon: -79.3832
      });
    });

    it("throws with the status and the start of the body when ip-api answers with an error status", async () => {
      const { client } = setup();
      nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(429, "x".repeat(600));

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow(
        new Error(`Could not get location for ip 203.0.113.10. Request failed with status code 429: ${"x".repeat(500)}`)
      );
    });

    it("throws with ip-api's message when it cannot locate the ip", async () => {
      const { client } = setup();
      nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(200, { status: "fail", message: "reserved range" });

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow(new Error("Could not get location for ip 203.0.113.10: reserved range"));
    });

    it("falls back to the status when ip-api gives no reason", async () => {
      const { client } = setup();
      nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(200, { status: "fail" });

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow(new Error("Could not get location for ip 203.0.113.10: fail"));
    });

    it("throws when a successful answer lacks location fields", async () => {
      const { client } = setup();
      nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(200, { status: "success", country: "Canada" });

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow();
    });

    it("gives up when ip-api answers slower than the request timeout", async () => {
      const { client } = setup({ timeoutMs: 20 });
      nock(GEOLOCATION_API).get("/json/203.0.113.10").delay(200).reply(200, {});

      await expect(client.getLocation("203.0.113.10")).rejects.toMatchObject({ name: "TimeoutError" });
    });

    it("waits out the ip-api spacing after every lookup, failed or not", async () => {
      const { client, timer } = setup();
      nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(500, "");

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow();

      expect(timer.delay).toHaveBeenCalledWith(MIN_IP_GEOLOCATION_SPACING_MS, undefined, { ref: false });
    });

    it("sends one lookup at a time and the next only after the spacing", async () => {
      const { client, timer } = setup();
      let endSpacing: () => void = () => undefined;
      timer.delay.mockImplementation(() => new Promise<void>(resolve => (endSpacing = resolve)) as never);
      const first = nock(GEOLOCATION_API).get("/json/203.0.113.10").reply(200, { status: "fail" });
      const second = nock(GEOLOCATION_API).get("/json/203.0.113.11").reply(200, { status: "fail" });

      const firstLookup = client.getLocation("203.0.113.10").catch(() => undefined);
      const secondLookup = client.getLocation("203.0.113.11").catch(() => undefined);
      await vi.waitFor(() => expect(timer.delay).toHaveBeenCalledTimes(1));

      expect(first.isDone()).toBe(true);
      expect(second.isDone()).toBe(false);

      endSpacing();
      await firstLookup;
      await vi.waitFor(() => expect(second.isDone()).toBe(true));
      endSpacing();
      await secondLookup;
    });
  });

  function setup(input: { timeoutMs?: number } = {}) {
    const dns = mock<DnsResolverService>();
    const timer = mock<TimerService>();
    timer.delay.mockResolvedValue(undefined as never);
    const config = mock<EnvConfig>({
      IP_GEOLOCATION_API_URL: `${GEOLOCATION_API}/json`,
      PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 1_000
    });
    const client = new IpGeolocationClient(dns, timer, config);

    return { client, dns, timer };
  }
});
