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
import type { TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import type { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import type { UserOutput } from "@src/user/repositories";
import { CloudflareConnectionService } from "./cloudflare-connection.service";

import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

const TOKEN = `cfut_${"a".repeat(48)}`;

describe(CloudflareConnectionService.name, () => {
  describe("find", () => {
    it("returns the active organization's connection the caller may read", async () => {
      const { service, repository, organizationId, connection } = setup();

      expect(await service.find()).toBe(connection);
      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "read");
      expect(repository.findOneBy).toHaveBeenCalledWith({ organizationId });
    });
  });

  describe("connect", () => {
    it("stores the token sealed for the organization, never as it came", async () => {
      const expiresAt = faker.date.future();
      const { service, repository, cipher, organizationId, zones, user } = setup({ expiresAt });

      await service.connect(TOKEN);

      expect(cipher.encrypt).toHaveBeenCalledWith({ organizationId }, TOKEN, { org: organizationId, purpose: "cloudflare_token" });
      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "create");
      expect(repository.save).toHaveBeenCalledWith({ organizationId, connectedByUserId: user.id, sealedToken: "sealed", zones, tokenExpiresAt: expiresAt });
      expect(JSON.stringify(repository.save.mock.calls)).not.toContain(TOKEN);
    });

    it("gives up the authorization the token replaces, once the token is stored", async () => {
      const { service, repository, access, replaced, wasInTransaction, organizationId } = setup();

      await service.connect(TOKEN);

      expect(repository.lockByOrganization).toHaveBeenCalledWith(organizationId);
      expect(wasInTransaction.lockConnection).toBe(true);
      expect(access.giveUp).toHaveBeenCalledWith(replaced);
      expect(access.giveUp.mock.invocationCallOrder[0]).toBeGreaterThan(repository.save.mock.invocationCallOrder[0]);
    });

    it("stores nothing for an organization deleted while Cloudflare answered, holding it until the token is stored", async () => {
      const { service, repository, cipher, access, organizationRepository, wasInTransaction, organizationId } = setup();
      await service.connect(TOKEN);
      expect(organizationRepository.findOneByAndLock).toHaveBeenCalledWith({ id: organizationId, deletedAt: null }, { strength: "no key update" });
      expect(wasInTransaction).toEqual({ lock: true, lockConnection: true, encrypt: true, save: true });
      [repository.save, cipher.encrypt, access.giveUp].forEach(call => call.mockClear());
      organizationRepository.findOneByAndLock.mockResolvedValue(undefined);

      await expect(service.connect(TOKEN)).rejects.toMatchObject({ status: 404 });

      expect(cipher.encrypt).not.toHaveBeenCalled();
      expect(repository.save).not.toHaveBeenCalled();
      expect(access.giveUp).not.toHaveBeenCalled();
    });

    it("has nothing to give up on a first connection", async () => {
      const { service, repository, access } = setup();
      repository.lockByOrganization.mockResolvedValue(undefined);

      await service.connect(TOKEN);

      expect(access.giveUp).not.toHaveBeenCalled();
    });

    it("keeps only the zones whose DNS records the token reaches", async () => {
      const { service, repository, client, zones } = setup();
      client.canReadDnsRecords.mockImplementation(async (_token, id) => id === zones[1].id);

      await service.connect(TOKEN);

      expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ zones: [zones[1]] }));
    });

    it("refuses a token that reaches no zone's DNS records", async () => {
      const { service, repository, client, cipher } = setup();
      client.canReadDnsRecords.mockResolvedValue(false);

      await expect(service.connect(TOKEN)).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_no_domains",
        message: expect.stringContaining("no access to the DNS records")
      });
      expect(cipher.encrypt).not.toHaveBeenCalled();
      expect(repository.save).not.toHaveBeenCalled();
    });

    it("stores nothing when a zone could not be checked", async () => {
      const { service, repository, client } = setup();
      client.canReadDnsRecords.mockRejectedValue(createError(503));

      await expect(service.connect(TOKEN)).rejects.toMatchObject({ status: 503 });
      expect(repository.save).not.toHaveBeenCalled();
    });

    it("sends the token nowhere when the caller may not connect", async () => {
      const { service, client, authService, organizationId } = setup();
      authService.throwUnlessCan.mockImplementation(() => {
        throw createError(403);
      });

      await expect(service.connect(TOKEN)).rejects.toMatchObject({ status: 403 });
      expect(authService.throwUnlessCan).toHaveBeenCalledWith("create", "CloudflareConnection", { organizationId });
      expect(client.readAccess).not.toHaveBeenCalled();
    });

    it("keeps the token out of the logs", async () => {
      const { service, logger } = setup();

      await service.connect(TOKEN);

      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "CLOUDFLARE_CONNECTED", zoneCount: 2 }));
      expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/cfut_|sealed/);
    });
  });

  describe("disconnect", () => {
    it("deletes the active organization's connection and gives up its access", async () => {
      const { service, repository, access, connection, organizationId } = setup();

      await service.disconnect();

      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "delete");
      expect(repository.deleteBy).toHaveBeenCalledWith({ organizationId }, { returning: true });
      expect(access.giveUp).toHaveBeenCalledWith(connection);
    });

    it("gives nothing up when there was no connection", async () => {
      const { service, repository, access } = setup();
      repository.deleteBy.mockImplementation(vi.fn().mockResolvedValue(undefined));

      await service.disconnect();

      expect(access.giveUp).not.toHaveBeenCalled();
    });
  });

  it("answers not found outside an organization", async () => {
    const { service, repository } = setup({ isOutsideOrganization: true });

    await expect(service.find()).rejects.toMatchObject({ status: 404 });
    await expect(service.connect(TOKEN)).rejects.toMatchObject({ status: 404 });
    await expect(service.disconnect()).rejects.toMatchObject({ status: 404, message: "Organization not found" });
    expect(repository.deleteBy).not.toHaveBeenCalled();
  });

  function setup(input: { expiresAt?: Date; isOutsideOrganization?: boolean } = {}) {
    const context = createOrganizationContext();
    const user = mock<UserOutput>({ id: faker.string.uuid() });
    const connection = mock<CloudflareConnectionOutput>();
    const zones = ["example.com", "example.org"].map(name => ({ id: faker.string.hexadecimal({ length: 32, casing: "lower", prefix: "" }), name }));
    const repository = mock<CloudflareConnectionRepository>();
    repository.accessibleBy.mockReturnValue(repository);
    repository.findOneBy.mockResolvedValue(connection);
    let isInTransaction = false;
    const wasInTransaction: Record<string, boolean> = {};
    const txService = mock<TxService>({
      transaction: async <T>(run: () => Promise<T>) => {
        isInTransaction = true;
        return await run().finally(() => (isInTransaction = false));
      }
    });
    repository.save.mockImplementation(async () => {
      wasInTransaction.save = isInTransaction;
      return connection;
    });
    const replaced = mock<CloudflareConnectionOutput>();
    repository.lockByOrganization.mockImplementation(async () => {
      wasInTransaction.lockConnection = isInTransaction;
      return replaced;
    });
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findOneByAndLock.mockImplementation(async () => {
      wasInTransaction.lock = isInTransaction;
      return mock<OrganizationOutput>();
    });
    repository.deleteBy.mockImplementation(vi.fn().mockResolvedValue(connection));
    const client = mock<CloudflareClientService>();
    client.readAccess.mockResolvedValue({ expiresAt: input.expiresAt ?? null, zones });
    client.canReadDnsRecords.mockResolvedValue(true);
    const access = mock<CloudflareAccessService>();
    const cipher = mock<SecretCipherService>();
    cipher.encrypt.mockImplementation(async () => {
      wasInTransaction.encrypt = isInTransaction;
      return "sealed";
    });
    const authService = mock<AuthService>({ currentUser: user, ability: mock<AuthService["ability"]>() });
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get.mockReturnValue(input.isOutsideOrganization ? undefined : context);
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new CloudflareConnectionService(
      repository,
      client,
      access,
      cipher,
      organizationRepository,
      txService,
      authService,
      executionContextService,
      () => logger
    );

    return {
      service,
      repository,
      client,
      access,
      cipher,
      organizationRepository,
      wasInTransaction,
      authService,
      logger,
      connection,
      replaced,
      zones,
      user,
      organizationId: context.organizationId
    };
  }
});
