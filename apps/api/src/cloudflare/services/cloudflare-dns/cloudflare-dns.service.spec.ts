import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import type {
  CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import type { CloudflareClientService, CnameRecord } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import { CloudflareDnsService } from "./cloudflare-dns.service";

const ORGANIZATION_ID = "org-1";
const TOKEN = `cfut_${faker.string.alphanumeric(48)}`;
const REPOINT = { domain: "app.example.com", fromLabels: ["oldlabel", "olderlabel"], toHost: "newlabel.new.net" };

describe(CloudflareDnsService.name, () => {
  it.each(["oldlabel.old.net", "OldLabel.old.net", "olderlabel.older.net"])(
    "points a record still at the deployment's earlier host %s to the new one",
    async content => {
      const { service, client, cipher, record } = setup({ content });

      expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("updated");

      expect(cipher.decrypt).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID }, "sealed", { org: ORGANIZATION_ID, purpose: "cloudflare_token" });
      expect(client.findCnameRecords).toHaveBeenCalledWith(TOKEN, "zone-1", "app.example.com");
      expect(client.pointCnameRecord).toHaveBeenCalledWith(TOKEN, "zone-1", record, "newlabel.new.net");
    }
  );

  it("changes nothing when the record already points at the new host", async () => {
    const { service, client } = setup({ content: "newlabel.new.net" });

    expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("updated");

    expect(client.pointCnameRecord).not.toHaveBeenCalled();
  });

  it.each(["shop.example.net", "oldlabelx.old.net", "x.oldlabel.net", "newlabel.elsewhere.net"])("never touches a record that points at %s", async content => {
    const { service, client } = setup({ content });

    expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("points_elsewhere");

    expect(client.pointCnameRecord).not.toHaveBeenCalled();
  });

  it.each([
    { state: "has no such record", count: 0 },
    { state: "has the record twice", count: 2 }
  ])("changes nothing when Cloudflare $state", async ({ count }) => {
    const { service, client } = setup({ count });

    expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("no_record");

    expect(client.pointCnameRecord).not.toHaveBeenCalled();
  });

  it("opens no token when the organization has no connection", async () => {
    const { service, cipher, client } = setup({ isConnected: false });

    expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("not_connected");

    expect(cipher.decrypt).not.toHaveBeenCalled();
    expect(client.findCnameRecords).not.toHaveBeenCalled();
  });

  it.each(["other.com", "notexample.com", "ample.com", "sub.app.example.com"])("opens no token when only %s was connected", async name => {
    const { service, cipher } = setup({ zones: [{ id: "zone-1", name }] });

    expect(await service.repoint(ORGANIZATION_ID, REPOINT)).toBe("domain_not_connected");

    expect(cipher.decrypt).not.toHaveBeenCalled();
  });

  it("looks in the most specific connected zone", async () => {
    const { service, client } = setup({
      zones: [
        { id: "zone-1", name: "example.com" },
        { id: "zone-2", name: "app.example.com" }
      ]
    });

    await service.repoint(ORGANIZATION_ID, REPOINT);

    expect(client.findCnameRecords).toHaveBeenCalledWith(TOKEN, "zone-2", "app.example.com");
  });

  it("records the change without the token", async () => {
    const { service, logger } = setup();

    await service.repoint(ORGANIZATION_ID, REPOINT);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "CLOUDFLARE_RECORD_UPDATED", domain: "app.example.com", from: "oldlabel.old.net", to: "newlabel.new.net" })
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/cfut_|sealed/);
  });

  describe("findUpdatable", () => {
    it("names the domains in connected zones without opening the token", async () => {
      const { service, cipher } = setup();

      expect(await service.findUpdatable(ORGANIZATION_ID, ["app.example.com", "example.com", "other.com"])).toEqual(
        new Set(["app.example.com", "example.com"])
      );

      expect(cipher.decrypt).not.toHaveBeenCalled();
    });

    it.each([
      { state: "there is no connection", input: { isConnected: false } },
      { state: "the token has expired", input: { tokenExpiresAt: new Date(Date.now() - 1000) } }
    ])("names none when $state", async ({ input }) => {
      const { service } = setup(input);

      expect(await service.findUpdatable(ORGANIZATION_ID, ["app.example.com"])).toEqual(new Set());
    });

    it("still counts on a token that expires later", async () => {
      const { service } = setup({ tokenExpiresAt: new Date(Date.now() + 60_000) });

      expect(await service.findUpdatable(ORGANIZATION_ID, ["app.example.com"])).toEqual(new Set(["app.example.com"]));
    });

    it("reads nothing for a deployment without domains", async () => {
      const { service, repository } = setup();

      expect(await service.findUpdatable(ORGANIZATION_ID, [])).toEqual(new Set());

      expect(repository.findOneBy).not.toHaveBeenCalled();
    });
  });

  function setup(input: { tokenExpiresAt?: Date; content?: string; count?: number; isConnected?: boolean; zones?: CloudflareZone[] } = {}) {
    const record: CnameRecord = { id: "record-1", type: "CNAME", name: "app.example.com", content: input.content ?? "oldlabel.old.net", ttl: 1, proxied: true };
    const repository = mock<CloudflareConnectionRepository>();
    repository.findOneBy.mockImplementation(async query =>
      input.isConnected === false || query?.organizationId !== ORGANIZATION_ID
        ? undefined
        : mock<CloudflareConnectionOutput>({
            sealedToken: "sealed",
            zones: input.zones ?? [{ id: "zone-1", name: "example.com" }],
            tokenExpiresAt: input.tokenExpiresAt ?? null
          })
    );
    const client = mock<CloudflareClientService>();
    client.findCnameRecords.mockResolvedValue(Array.from({ length: input.count ?? 1 }, () => record));
    const cipher = mock<SecretCipherService>();
    cipher.decrypt.mockResolvedValue(TOKEN);
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new CloudflareDnsService(
      repository,
      client,
      cipher,
      vi.fn<CreateLogger>(() => logger)
    );

    return { service, repository, client, cipher, logger, record };
  }
});
