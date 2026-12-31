import { faker } from "@faker-js/faker";
import createError from "http-errors";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type {
  CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import type { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import type { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { UserOutput } from "@src/user/repositories";
import { CloudflareDomainsService } from "./cloudflare-domains.service";

import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

const TOKEN = "access-1";
const ZONES = [
  { id: "zone-2", name: "example.org" },
  { id: "zone-1", name: "example.com" }
];

describe(CloudflareDomainsService.name, () => {
  it("lists every domain the connection reaches in order", async () => {
    const { service, repository, client, organizationId } = setup();

    expect(await service.list()).toEqual(["example.com", "example.org"]);

    expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "read");
    expect(repository.findOneBy).toHaveBeenCalledWith({ organizationId });
    expect(client.listAllZones).toHaveBeenCalledWith(TOKEN);
  });

  it("connects only the chosen domains", async () => {
    const { service, repository, client, connection, saved } = setup();

    expect(await service.choose(["example.org"])).toBe(saved);

    expect(client.canReadDnsRecords.mock.calls).toEqual([[TOKEN, "zone-2"]]);
    expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "update");
    expect(repository.updateBy).toHaveBeenCalledWith({ id: connection.id }, { zones: [ZONES[0]] }, { returning: true });
  });

  it("changes nothing when one of the domains isn't in the account", async () => {
    const { service, repository } = setup();

    await expect(service.choose(["example.com", "other.com"])).rejects.toMatchObject({
      status: 422,
      errorCode: "cloudflare_domain_not_reachable",
      message: "Cloudflare doesn't let Console update other.com."
    });
    expect(repository.updateBy).not.toHaveBeenCalled();
  });

  it("changes nothing when the DNS records of a domain can't be read", async () => {
    const { service, repository, client } = setup();
    client.canReadDnsRecords.mockImplementation(async (_token, id) => id !== "zone-1");

    await expect(service.choose(["example.com", "example.org"])).rejects.toMatchObject({
      status: 422,
      message: "Cloudflare doesn't let Console update example.com."
    });
    expect(repository.updateBy).not.toHaveBeenCalled();
  });

  it("asks to connect again once the authorization is refused", async () => {
    const { service, access, client } = setup();
    access.openToken.mockResolvedValue(undefined);

    await expect(service.list()).rejects.toMatchObject({
      status: 422,
      errorCode: "cloudflare_needs_reconnecting",
      message: expect.stringContaining("Connect it again")
    });
    expect(client.listAllZones).not.toHaveBeenCalled();
  });

  it("asks to connect again when access was withdrawn before the token ran out", async () => {
    const { service, client } = setup();
    client.listAllZones.mockRejectedValue(createError(422, { errorCode: "cloudflare_token_refused" }));

    await expect(service.list()).rejects.toMatchObject({ status: 422, errorCode: "cloudflare_needs_reconnecting" });
  });

  it("passes on that Cloudflare is unavailable", async () => {
    const { service, client } = setup();
    client.listAllZones.mockRejectedValue(createError(503, { errorCode: "cloudflare_unavailable" }));

    await expect(service.list()).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_unavailable" });
  });

  it("answers not found without a connection", async () => {
    const { service, repository, access } = setup();
    repository.findOneBy.mockResolvedValue(undefined);

    await expect(service.list()).rejects.toMatchObject({ status: 404, errorCode: "cloudflare_not_connected", message: "Cloudflare isn't connected." });
    expect(access.openToken).not.toHaveBeenCalled();
  });

  it("changes nothing when the connection was replaced meanwhile", async () => {
    const { service, repository } = setup();
    repository.updateBy.mockImplementation(vi.fn().mockResolvedValue(undefined));

    await expect(service.choose(["example.com"])).rejects.toMatchObject({
      status: 409,
      errorCode: "cloudflare_connection_replaced",
      message: expect.stringContaining("Choose the domains again")
    });
  });

  it("answers not found outside an organization", async () => {
    const { service, repository } = setup({ isOutsideOrganization: true });

    await expect(service.list()).rejects.toMatchObject({ status: 404, message: "Organization not found" });
    expect(repository.findOneBy).not.toHaveBeenCalled();
  });

  function setup(input: { isOutsideOrganization?: boolean } = {}) {
    const context = createOrganizationContext();
    const connection = mock<CloudflareConnectionOutput>({ id: faker.string.uuid(), organizationId: context.organizationId });
    const saved = mock<CloudflareConnectionOutput>();
    const repository = mock<CloudflareConnectionRepository>();
    repository.accessibleBy.mockReturnValue(repository);
    repository.findOneBy.mockResolvedValue(connection);
    repository.updateBy.mockImplementation(vi.fn().mockResolvedValue(saved));
    const access = mock<CloudflareAccessService>();
    access.openToken.mockResolvedValue(TOKEN);
    const client = mock<CloudflareClientService>();
    client.listAllZones.mockResolvedValue(ZONES);
    client.canReadDnsRecords.mockResolvedValue(true);
    const authService = mock<AuthService>({ currentUser: mock<UserOutput>({ id: faker.string.uuid() }), ability: mock<AuthService["ability"]>() });
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get.mockReturnValue(input.isOutsideOrganization ? undefined : context);
    const service = new CloudflareDomainsService(repository, access, client, authService, executionContextService, () => mock<ReturnType<CreateLogger>>());

    return { service, repository, access, client, connection, saved, organizationId: context.organizationId };
  }
});
