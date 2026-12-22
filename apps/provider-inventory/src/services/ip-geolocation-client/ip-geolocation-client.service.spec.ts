import type { CityResponse } from "maxmind";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DnsResolverService } from "@src/services/dns-resolver/dns-resolver.service";
import type { IpGeolocationDatabaseService } from "@src/services/ip-geolocation-database/ip-geolocation-database.service";
import { IpGeolocationClient } from "./ip-geolocation-client.service";

describe(IpGeolocationClient.name, () => {
  describe("resolveIp", () => {
    it("returns the host of a provider registered by ip without resolving it", async () => {
      const { client, dns } = setup();

      await expect(client.resolveIp("https://203.0.113.10:8443")).resolves.toBe("203.0.113.10");
      expect(dns.resolve4).not.toHaveBeenCalled();
    });

    it("returns the address of a provider registered by ipv6 literal without its brackets", async () => {
      const { client, dns } = setup();

      await expect(client.resolveIp("https://[2001:db8::1]:8443")).resolves.toBe("2001:db8::1");
      expect(dns.resolve4).not.toHaveBeenCalled();
    });

    it("returns the lowest ipv4 address the host name resolves to", async () => {
      const { client, dns } = setup();
      dns.resolve4.mockResolvedValue(["203.0.113.20", "198.51.100.7", "203.0.113.3"]);

      await expect(client.resolveIp("https://provider.test:8443")).resolves.toBe("198.51.100.7");
      expect(dns.resolve4).toHaveBeenCalledWith("provider.test");
    });

    it("compares ipv4 addresses by value rather than as text", async () => {
      const { client, dns } = setup();
      dns.resolve4.mockResolvedValue(["8.8.8.100", "8.8.8.20", "9.0.0.1"]);

      await expect(client.resolveIp("https://provider.test:8443")).resolves.toBe("8.8.8.20");
    });

    it("weighs earlier octets above later ones", async () => {
      const { client, dns } = setup();
      dns.resolve4.mockResolvedValue(["10.0.0.255", "9.255.255.255"]);

      await expect(client.resolveIp("https://provider.test:8443")).resolves.toBe("9.255.255.255");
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
    it("maps the record the database holds for the ip", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(
        mock<CityResponse>({
          country: { iso_code: "CA", names: { en: "Canada" } },
          subdivisions: [{ iso_code: undefined, names: { en: "Ontario" } }],
          location: { latitude: 43.6532, longitude: -79.3832 }
        })
      );

      await expect(client.getLocation("203.0.113.10")).resolves.toEqual({
        region: "Ontario",
        regionCode: null,
        country: "Canada",
        countryCode: "CA",
        lat: 43.6532,
        lon: -79.3832
      });
      expect(database.lookup).toHaveBeenCalledWith("203.0.113.10");
    });

    it("keeps the region code when the record carries one", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(
        mock<CityResponse>({
          country: { iso_code: "CA", names: { en: "Canada" } },
          subdivisions: [{ iso_code: "ON", names: { en: "Ontario" } }],
          location: { latitude: 43.6532, longitude: -79.3832 }
        })
      );

      await expect(client.getLocation("203.0.113.10")).resolves.toMatchObject({ region: "Ontario", regionCode: "ON" });
    });

    it("leaves the region empty when the record names none", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(
        mock<CityResponse>({
          country: { iso_code: "SG", names: { en: "Singapore" } },
          subdivisions: undefined,
          location: { latitude: 1.29, longitude: 103.85 }
        })
      );

      await expect(client.getLocation("203.0.113.10")).resolves.toMatchObject({ region: null, regionCode: null, countryCode: "SG" });
    });

    it("throws when the database has no record for the ip", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(null);

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow(
        new Error("Could not get location for ip 203.0.113.10: not found in the IP geolocation database")
      );
    });

    it("throws when the record has no country", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(mock<CityResponse>({ country: undefined, location: { latitude: 1, longitude: 2 } }));

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow("not found in the IP geolocation database");
    });

    it("throws when the record has no coordinates", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(mock<CityResponse>({ country: { iso_code: "CA", names: { en: "Canada" } }, location: undefined }));

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow("not found in the IP geolocation database");
    });

    it.each([
      { field: "an english country name", countryName: undefined },
      { field: "a country code", countryCode: undefined },
      { field: "a latitude", latitude: undefined },
      { field: "a longitude", longitude: undefined }
    ])("throws when the record has no $field", async missing => {
      const { client, database } = setup();
      const { countryName, countryCode, latitude, longitude } = { countryName: "Canada", countryCode: "CA", latitude: 1, longitude: 2, ...missing };
      database.lookup.mockResolvedValue(
        mock<CityResponse>({ country: { iso_code: countryCode, names: { en: countryName } }, location: { latitude, longitude } })
      );

      await expect(client.getLocation("203.0.113.10")).rejects.toThrow("not found in the IP geolocation database");
    });

    it("keeps a coordinate of zero", async () => {
      const { client, database } = setup();
      database.lookup.mockResolvedValue(
        mock<CityResponse>({ country: { iso_code: "GH", names: { en: "Ghana" } }, location: { latitude: 0, longitude: 0 } })
      );

      await expect(client.getLocation("203.0.113.10")).resolves.toMatchObject({ lat: 0, lon: 0 });
    });

    it("passes a database failure through", async () => {
      const { client, database } = setup();
      const error = new Error("IP geolocation database is not loaded");
      database.lookup.mockRejectedValue(error);

      await expect(client.getLocation("203.0.113.10")).rejects.toBe(error);
    });
  });

  function setup() {
    const dns = mock<DnsResolverService>();
    const database = mock<IpGeolocationDatabaseService>();
    const client = new IpGeolocationClient(dns, database);

    return { client, dns, database };
  }
});
