import type dns from "node:dns";
import { BlockList } from "node:net";
import { describe, expect, it } from "vitest";

import { assertPublicHost, createForbidPrivateNetworkLookup, isForbiddenAddressError, isPrivateAddress } from "./private-network";

describe("private-network", () => {
  describe(createForbidPrivateNetworkLookup.name, () => {
    it.each([
      ["10.0.0.5", 4],
      ["100.64.1.1", 4],
      ["127.0.0.1", 4],
      ["169.254.169.254", 4],
      ["172.16.0.1", 4],
      ["192.168.1.1", 4],
      ["192.0.0.8", 4],
      ["198.18.0.1", 4],
      ["224.0.0.1", 4],
      ["240.0.0.1", 4],
      ["::1", 6],
      ["::ffff:127.0.0.1", 6],
      ["64:ff9b::7f00:1", 6],
      ["64:ff9b:1::a00:1", 6],
      ["2002:7f00:1::1", 6],
      ["fd00::1", 6],
      ["fe80::1", 6],
      ["ff02::1", 6]
    ])("refuses a host that resolves to %s", async (address, family) => {
      const lookup = createForbidPrivateNetworkLookup(resolvingTo([{ address, family }]));

      await expect(lookupAll(lookup, "provider.example.com")).rejects.toMatchObject({
        code: "EFORBIDDEN",
        message: `Hostname provider.example.com resolved to forbidden address ${address}`
      });
    });

    it("refuses a host when any of its addresses is private", async () => {
      const lookup = createForbidPrivateNetworkLookup(
        resolvingTo([
          { address: "203.0.113.10", family: 4 },
          { address: "10.0.0.5", family: 4 }
        ])
      );

      await expect(lookupAll(lookup, "provider.example.com")).rejects.toMatchObject({ code: "EFORBIDDEN" });
    });

    it("returns every address of a public host when all addresses are asked for", async () => {
      const addresses = [
        { address: "203.0.113.10", family: 4 },
        { address: "2001:db8::1", family: 6 }
      ];
      const lookup = createForbidPrivateNetworkLookup(resolvingTo(addresses));

      await expect(lookupAll(lookup, "provider.example.com")).resolves.toEqual(addresses);
    });

    it("returns the first address of a public host when one address is asked for", async () => {
      const lookup = createForbidPrivateNetworkLookup(
        resolvingTo([
          { address: "203.0.113.10", family: 4 },
          { address: "203.0.113.11", family: 4 }
        ])
      );

      const result = await new Promise((resolve, reject) =>
        lookup("provider.example.com", {}, (err, address, family) => (err ? reject(err) : resolve({ address, family })))
      );

      expect(result).toEqual({ address: "203.0.113.10", family: 4 });
    });

    it("passes a resolution failure through", async () => {
      const failure: NodeJS.ErrnoException = Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      const lookup = createForbidPrivateNetworkLookup((_hostname, _options, callback) => callback(failure, []));

      await expect(lookupAll(lookup, "missing.example.com")).rejects.toBe(failure);
    });
  });

  describe(assertPublicHost.name, () => {
    it("refuses an IPv4 loopback literal", async () => {
      await expect(assertPublicHost("http://127.0.0.1:8443")).rejects.toMatchObject({ code: "EFORBIDDEN" });
    });

    it("refuses an IPv6 loopback literal", async () => {
      await expect(assertPublicHost("https://[::1]:8443")).rejects.toMatchObject({ code: "EFORBIDDEN" });
    });

    it("refuses a cloud metadata address", async () => {
      await expect(assertPublicHost("http://169.254.169.254/latest")).rejects.toMatchObject({ code: "EFORBIDDEN" });
    });

    it("rejects rather than throws for a URL it cannot parse", async () => {
      const result = assertPublicHost("not a url");

      await expect(result).rejects.toThrow(TypeError);
    });

    it("accepts a public IPv4 literal", async () => {
      await expect(assertPublicHost("https://203.0.113.10:8443")).resolves.toBeUndefined();
    });

    it("checks a name through the lookup it is given", async () => {
      const lookup = createForbidPrivateNetworkLookup(resolvingTo([{ address: "10.0.0.5", family: 4 }]));

      await expect(assertPublicHost("https://provider.example.com:8443", lookup)).rejects.toMatchObject({ code: "EFORBIDDEN" });
    });

    it("accepts a name the lookup resolves to a public address", async () => {
      const lookup = createForbidPrivateNetworkLookup(resolvingTo([{ address: "203.0.113.10", family: 4 }]));

      await expect(assertPublicHost("https://provider.example.com:8443", lookup)).resolves.toBeUndefined();
    });
  });

  describe(isPrivateAddress.name, () => {
    it.each(["10.0.0.7", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"])("treats %s as private", address => {
      expect(isPrivateAddress(address)).toBe(true);
    });

    it.each(["203.0.113.10", "8.8.8.8", "2001:4860:4860::8888"])("treats %s as public", address => {
      expect(isPrivateAddress(address)).toBe(false);
    });

    it("checks an ipv6 address against the ipv6 rules of the block list", () => {
      const blockList = new BlockList();
      blockList.addAddress("2001:db8::1", "ipv6");

      expect(isPrivateAddress("2001:db8::1", blockList)).toBe(true);
    });
  });

  describe(isForbiddenAddressError.name, () => {
    it("recognizes a refusal from the public host check", () => {
      expect(isForbiddenAddressError(Object.assign(new Error("forbidden"), { code: "EFORBIDDEN" }))).toBe(true);
    });

    it("recognizes a refusal made while connecting", () => {
      const refusal = Object.assign(new Error("forbidden"), { code: "EFORBIDDEN" });

      expect(isForbiddenAddressError(new TypeError("fetch failed", { cause: refusal }))).toBe(true);
    });

    it("does not treat other failures as refusals", () => {
      const resolutionFailure = Object.assign(new Error("not found"), { code: "ENOTFOUND" });

      expect(isForbiddenAddressError(resolutionFailure)).toBe(false);
      expect(isForbiddenAddressError(new TypeError("fetch failed", { cause: resolutionFailure }))).toBe(false);
      expect(isForbiddenAddressError(undefined)).toBe(false);
      expect(isForbiddenAddressError({ cause: { code: "EFORBIDDEN" } })).toBe(false);
    });
  });
});

function resolvingTo(addresses: dns.LookupAddress[]) {
  return (_hostname: string, _options: dns.LookupAllOptions, callback: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) =>
    callback(null, addresses);
}

function lookupAll(lookup: ReturnType<typeof createForbidPrivateNetworkLookup>, hostname: string) {
  return new Promise((resolve, reject) => lookup(hostname, { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses))));
}
