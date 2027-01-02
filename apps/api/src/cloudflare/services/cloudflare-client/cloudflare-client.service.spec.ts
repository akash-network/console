import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { CloudflareClientService } from "./cloudflare-client.service";

const TOKEN = `cfut_${"a".repeat(48)}`;
const ACCOUNT_TOKEN = `cfat_${"b".repeat(48)}`;
const ZONE_ID = "0123456789abcdef0123456789abcdef";
const ACCOUNT_ID = "fedcba9876543210fedcba9876543210";
const RECORD = {
  id: "00000000000000000000000000000001",
  type: "CNAME" as const,
  name: "app.example.com",
  content: "old.host.net",
  ttl: 1,
  proxied: true
};

describe(CloudflareClientService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("readAccess", () => {
    it("reads a user's token over fixed addresses, refusing redirects and bounding the wait", async () => {
      const { client, fetchMock } = setup({ zones: [{ id: ZONE_ID, name: "Example.com" }] });

      expect(await client.readAccess(TOKEN)).toEqual({ expiresAt: null, zones: [{ id: ZONE_ID, name: "example.com" }] });

      const request = { headers: { Accept: "application/json", Authorization: `Bearer ${TOKEN}` }, redirect: "error", signal: expect.any(AbortSignal) };
      expect(fetchMock.mock.calls).toEqual([
        ["https://api.cloudflare.com/client/v4/zones?status=active&per_page=50", request],
        ["https://api.cloudflare.com/client/v4/user/tokens/verify", request]
      ]);
    });

    it("verifies an account's token under the account that holds its domains", async () => {
      const { client, fetchMock } = setup({ zones: [{ id: ZONE_ID, name: "example.com" }] });

      await client.readAccess(ACCOUNT_TOKEN);

      expect(fetchMock.mock.calls[1][0]).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/tokens/verify`);
    });

    it("reports no domains for an account's token that reaches none, since nothing names its account", async () => {
      const { client, fetchMock } = setup({ zones: [] });

      expect(await client.readAccess(ACCOUNT_TOKEN)).toEqual({ zones: [], expiresAt: null });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("returns when the token expires", async () => {
      const { client } = setup({ verification: { status: "active", expires_on: "2027-03-01T00:00:00Z" } });

      expect(await client.readAccess(TOKEN)).toMatchObject({ expiresAt: new Date("2027-03-01T00:00:00Z") });
    });

    it.each(["disabled", "expired"])("refuses a token that is %s", async status => {
      const { client } = setup({ verification: { status } });

      await expect(client.readAccess(TOKEN)).rejects.toMatchObject({ status: 422, errorCode: "cloudflare_token_refused" });
    });

    it.each([400, 401, 403])("refuses a token Cloudflare answers %i to", async status => {
      const { client } = setup({ status, body: { errors: [{ message: TOKEN }] } });

      await expect(client.readAccess(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_token_refused",
        message: expect.stringContaining("didn't accept this token")
      });
    });

    it("accepts a token reaching exactly 50 zones", async () => {
      const { client } = setup({ totalZones: 50 });

      expect(await client.readAccess(TOKEN)).toMatchObject({ zones: [] });
    });

    it("refuses a token reaching more than 50 zones", async () => {
      const { client } = setup({ totalZones: 51 });

      await expect(client.readAccess(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_token_too_broad",
        message: expect.stringContaining("more than 50 domains")
      });
    });

    it.each(["../../accounts", `${ZONE_ID}/x`, `x${ZONE_ID}`, ZONE_ID.toUpperCase()])("refuses an id that isn't Cloudflare's format: %s", async id => {
      const zone = { id: ZONE_ID, name: "example.com" };

      await expect(setup({ zones: [{ ...zone, id }] }).client.readAccess(TOKEN)).rejects.toMatchObject({ status: 503 });
      await expect(setup({ zones: [{ ...zone, account: { id } }] }).client.readAccess(ACCOUNT_TOKEN)).rejects.toMatchObject({ status: 503 });
    });
  });

  describe("listAllZones", () => {
    it("reads every page of the domains an authorization reaches", async () => {
      const { client, fetchMock } = setup({ totalZones: 101, zones: [{ id: ZONE_ID, name: "Example.com" }] });

      expect(await client.listAllZones(TOKEN)).toEqual(Array(3).fill({ id: ZONE_ID, name: "example.com" }));

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        "https://api.cloudflare.com/client/v4/zones?status=active&per_page=50",
        "https://api.cloudflare.com/client/v4/zones?status=active&per_page=50&page=2",
        "https://api.cloudflare.com/client/v4/zones?status=active&per_page=50&page=3"
      ]);
    });

    it("reads a single page when it holds everything", async () => {
      const { client, fetchMock } = setup({ totalZones: 50 });

      await client.listAllZones(TOKEN);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("reads as many as 500 domains and suggests an API token past that", async () => {
      expect(await setup({ totalZones: 500 }).client.listAllZones(TOKEN)).toEqual([]);

      const { client, fetchMock } = setup({ totalZones: 501 });
      fetchMock.mockClear();
      await expect(client.listAllZones(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_too_many_domains",
        message: expect.stringContaining("more than 500 domains")
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("when Cloudflare is not answering properly", () => {
    it.each([429, 500, 503])("reports it unavailable on a %i", async status => {
      const { client, logger } = setup({ status, body: {} });

      await expect(client.readAccess(TOKEN)).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_REQUEST_FAILED", operation: "list_zones", reason: "failed", status });
    });

    it.each([{ body: { result: {} } }, { body: "<html>" }])("reports it unavailable on an answer it can't read", async ({ body }) => {
      const { client } = setup({ body });

      await expect(client.readAccess(TOKEN)).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
    });

    it("never lets the token into the error or the logs", async () => {
      const { client, logger, fetchMock } = setup({ body: {} });
      fetchMock.mockRejectedValue(new Error(`failed with Bearer ${TOKEN}`));

      const error = await client.readAccess(TOKEN).catch(caught => caught);

      expect(error).toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify([error, error.message, error.stack, logger.warn.mock.calls])).not.toContain(TOKEN);
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_REQUEST_FAILED", operation: "list_zones", reason: "unreachable" });
    });
  });

  describe("findCnameRecords", () => {
    it("asks for the CNAME records of exactly one name and keeps only those", async () => {
      const { client, fetchMock } = setup({ body: { result: [RECORD, { ...RECORD, id: ACCOUNT_ID, name: "www.example.com" }] } });

      expect(await client.findCnameRecords(TOKEN, ZONE_ID, "app.example.com")).toEqual([RECORD]);
      expect(fetchMock.mock.calls[0][0]).toBe(`https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=CNAME&name.exact=app.example.com`);
    });

    it("can't be led to another path or filter by the name it looks for", async () => {
      const { client, fetchMock } = setup({ body: { result: [] } });

      await client.findCnameRecords(TOKEN, ZONE_ID, "a.com&type=A/../x");

      expect(fetchMock.mock.calls[0][0]).toBe(
        `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?type=CNAME&name.exact=a.com%26type%3DA%2F..%2Fx`
      );
    });

    it("refuses an answer holding another type of record", async () => {
      const { client } = setup({ body: { result: [{ ...RECORD, type: "A" }] } });

      await expect(client.findCnameRecords(TOKEN, ZONE_ID, "app.example.com")).rejects.toMatchObject({ status: 503 });
    });
  });

  describe("pointCnameRecord", () => {
    it("changes only the target of the record", async () => {
      const { client, fetchMock } = setup({ body: { result: { ...RECORD, content: "new.host.net" } } });

      await client.pointCnameRecord(TOKEN, ZONE_ID, RECORD, "new.host.net");

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe(`https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records/${RECORD.id}`);
      expect(request).toMatchObject({
        method: "PATCH",
        redirect: "error",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }
      });
      expect(JSON.parse(String(request?.body))).toEqual({ type: "CNAME", name: "app.example.com", content: "new.host.net", ttl: 1, proxied: true });
    });

    it.each([{ content: "old.host.net" }, { id: ACCOUNT_ID, content: "new.host.net" }])(
      "fails when Cloudflare doesn't confirm the change: %o",
      async confirmed => {
        const { client, logger } = setup({ body: { result: { ...RECORD, ...confirmed } } });

        await expect(client.pointCnameRecord(TOKEN, ZONE_ID, RECORD, "new.host.net")).rejects.toMatchObject({ status: 503 });
        expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_REQUEST_FAILED", operation: "update_record", reason: "record_not_updated" });
      }
    );

    it("reports a token that may no longer edit records as refused", async () => {
      const { client } = setup({ status: 403, body: {} });

      await expect(client.pointCnameRecord(TOKEN, ZONE_ID, RECORD, "new.host.net")).rejects.toMatchObject({ errorCode: "cloudflare_token_refused" });
    });

    it.each([
      { zoneId: "../user", record: {} },
      { zoneId: ZONE_ID, record: { id: "../../x" } }
    ])("sends nothing for an id that isn't Cloudflare's format: %o", async ({ zoneId, record }) => {
      const { client, fetchMock } = setup({ body: {} });

      await expect(client.pointCnameRecord(TOKEN, zoneId, { ...RECORD, ...record }, "new.host.net")).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("canReadDnsRecords", () => {
    it.each([
      { status: 200, expected: true },
      { status: 403, expected: false }
    ])("answers $expected on a $status", async ({ status, expected }) => {
      const { client, fetchMock } = setup({ status, body: {} });

      expect(await client.canReadDnsRecords(TOKEN, ZONE_ID)).toBe(expected);
      expect(fetchMock.mock.calls[0][0]).toBe(`https://api.cloudflare.com/client/v4/zones/${ZONE_ID}/dns_records?per_page=1`);
    });

    it("never sends a zone id that isn't Cloudflare's format", async () => {
      const { client, fetchMock } = setup({ body: {} });

      await expect(client.canReadDnsRecords(TOKEN, "../user")).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  function setup(input: {
    status?: number;
    body?: unknown;
    zones?: { id: string; name: string; account?: { id: string } }[];
    totalZones?: number;
    verification?: { status: string; expires_on?: string };
  }) {
    const zones = (input.zones ?? []).map(zone => ({ account: { id: ACCOUNT_ID }, ...zone }));
    const zoneList = { result: zones, result_info: { total_count: input.totalZones ?? zones.length } };
    const verification = { result: input.verification ?? { status: "active" } };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
      const body = input.body ?? (String(url).endsWith("/verify") ? verification : zoneList);

      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: input.status ?? 200 });
    });
    const logger = mock<ReturnType<CreateLogger>>();

    return { client: new CloudflareClientService(() => logger), fetchMock, logger };
  }
});
