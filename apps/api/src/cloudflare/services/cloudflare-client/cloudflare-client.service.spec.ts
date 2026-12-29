import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import { CloudflareClientService } from "./cloudflare-client.service";

const TOKEN = `cfut_${"a".repeat(48)}`;
const ZONE_ID = "0123456789abcdef0123456789abcdef";

describe(CloudflareClientService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("verifyToken", () => {
    it("asks Cloudflare over a fixed address, refusing redirects and bounding the wait", async () => {
      const { client, fetchMock } = setup({ body: { result: { status: "active" } } });

      expect(await client.verifyToken(TOKEN)).toEqual({ expiresAt: null });
      expect(fetchMock).toHaveBeenCalledWith("https://api.cloudflare.com/client/v4/user/tokens/verify", {
        headers: { Accept: "application/json", Authorization: `Bearer ${TOKEN}` },
        redirect: "error",
        signal: expect.any(AbortSignal)
      });
    });

    it("returns when the token expires", async () => {
      const { client } = setup({ body: { result: { status: "active", expires_on: "2027-03-01T00:00:00Z" } } });

      expect(await client.verifyToken(TOKEN)).toEqual({ expiresAt: new Date("2027-03-01T00:00:00Z") });
    });

    it.each(["disabled", "expired"])("refuses a token that is %s", async status => {
      const { client } = setup({ body: { result: { status } } });

      await expect(client.verifyToken(TOKEN)).rejects.toMatchObject({ status: 422, errorCode: "cloudflare_token_refused" });
    });

    it.each([400, 401, 403])("refuses a token Cloudflare answers %i to", async status => {
      const { client } = setup({ status, body: { errors: [{ message: TOKEN }] } });

      await expect(client.verifyToken(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_token_refused",
        message: expect.stringContaining("didn't accept this token")
      });
    });
  });

  describe("when Cloudflare is not answering properly", () => {
    it.each([429, 500, 503])("reports it unavailable on a %i", async status => {
      const { client, logger } = setup({ status, body: {} });

      await expect(client.verifyToken(TOKEN)).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_REQUEST_FAILED", operation: "verify_token", reason: "failed", status });
    });

    it.each([{ body: { result: {} } }, { body: "<html>" }])("reports it unavailable on an answer it can't read", async ({ body }) => {
      const { client } = setup({ body });

      await expect(client.verifyToken(TOKEN)).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
    });

    it("never lets the token into the error or the logs", async () => {
      const { client, logger, fetchMock } = setup({ body: {} });
      fetchMock.mockRejectedValue(new Error(`failed with Bearer ${TOKEN}`));

      const error = await client.verifyToken(TOKEN).catch(caught => caught);

      expect(error).toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
      expect(error.cause).toBeUndefined();
      expect(JSON.stringify([error, error.message, error.stack, logger.warn.mock.calls])).not.toContain(TOKEN);
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_REQUEST_FAILED", operation: "verify_token", reason: "unreachable" });
    });
  });

  describe("listZones", () => {
    it("returns the active zones the token reaches, with lowercase names", async () => {
      const { client, fetchMock } = setup({
        body: { result: [{ id: ZONE_ID, name: "Example.com", owner: { email: faker.internet.email() } }], result_info: { total_count: 1 } }
      });

      expect(await client.listZones(TOKEN)).toEqual([{ id: ZONE_ID, name: "example.com" }]);
      expect(fetchMock.mock.calls[0][0]).toBe("https://api.cloudflare.com/client/v4/zones?status=active&per_page=50");
    });

    it("accepts a token reaching exactly 50 zones", async () => {
      const { client } = setup({ body: { result: [], result_info: { total_count: 50 } } });

      expect(await client.listZones(TOKEN)).toEqual([]);
    });

    it("refuses a token reaching more than 50 zones", async () => {
      const { client } = setup({ body: { result: [], result_info: { total_count: 51 } } });

      await expect(client.listZones(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_token_too_broad",
        message: expect.stringContaining("more than 50 domains")
      });
    });

    it.each(["../../accounts", `${ZONE_ID}/x`, `x${ZONE_ID}`, ZONE_ID.toUpperCase()])("refuses a zone id that isn't Cloudflare's format: %s", async id => {
      const { client } = setup({ body: { result: [{ id, name: "example.com" }], result_info: { total_count: 1 } } });

      await expect(client.listZones(TOKEN)).rejects.toMatchObject({ status: 503 });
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

  function setup(input: { status?: number; body: unknown }) {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(typeof input.body === "string" ? input.body : JSON.stringify(input.body), { status: input.status ?? 200 }));
    const logger = mock<ReturnType<CreateLogger>>();

    return { client: new CloudflareClientService(() => logger), fetchMock, logger };
  }
});
