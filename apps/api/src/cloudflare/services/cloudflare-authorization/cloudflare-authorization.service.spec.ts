import { faker } from "@faker-js/faker";
import { addMinutes } from "date-fns";
import createError from "http-errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AuthService } from "@src/auth/services/auth.service";
import type { CloudflareZone } from "@src/cloudflare/model-schemas";
import type {
  CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import type { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import type { CloudflareClientService } from "@src/cloudflare/services/cloudflare-client/cloudflare-client.service";
import type { CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import type { TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { OrganizationOutput, OrganizationRepository } from "@src/organization/repositories/organization/organization.repository";
import { SECRET_UNREADABLE_ERROR_CODE } from "@src/secret/config/secret-at-rest.config";
import type { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import type { UserOutput } from "@src/user/repositories";
import { CloudflareAuthorizationService } from "./cloudflare-authorization.service";

import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

const CODE = "one-time-code";
const ZONES = [
  { id: "zone-1", name: "example.com" },
  { id: "zone-2", name: "example.org" }
];

describe(CloudflareAuthorizationService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([true, false])("is available when the app is set up: %s", isConfigured => {
    expect(setup({ isConfigured }).service.isAvailable).toBe(isConfigured);
  });

  describe("start", () => {
    it("sends the owner to Cloudflare with a state that carries the verifier sealed for this organization", async () => {
      const { service, oauth, cipher, organizationId, user, startedState } = setup();

      expect(await service.start()).toBe("https://dash.cloudflare.com/authorize");

      const { codeVerifier, state } = oauth.authorizeUrl.mock.calls[0][0];
      expect(codeVerifier).toMatch(/^[\w-]{43}$/);
      expect(state).toBe(`${organizationId}.sealed-state`);
      expect(cipher.encrypt).toHaveBeenCalledWith({ organizationId }, expect.any(String), { org: organizationId, purpose: "cloudflare_authorization_state" });
      expect(startedState()).toMatchObject({ userId: user.id, codeVerifier });
    });

    it("never uses a verifier twice", async () => {
      const { service, oauth } = setup();

      await service.start();
      await service.start();

      const [first, second] = oauth.authorizeUrl.mock.calls.map(([{ codeVerifier }]) => codeVerifier);
      expect(first).not.toBe(second);
    });
  });

  describe("complete", () => {
    it("connects with no domain to update until some are chosen", async () => {
      const { service, complete, repository, oauth, client, access, organizationId, user, grant, connection, startedState } = setup();
      await service.start();

      expect(await complete()).toBe(connection);

      expect(oauth.exchangeCode).toHaveBeenCalledWith({ code: CODE, codeVerifier: startedState().codeVerifier });
      expect(client.listAllZones).toHaveBeenCalledWith(grant.accessToken);
      expect(access.sealGrant).toHaveBeenCalledWith(organizationId, grant);
      expect(repository.accessibleBy).toHaveBeenCalledWith(expect.anything(), "create");
      expect(repository.save).toHaveBeenCalledWith({
        organizationId,
        connectedByUserId: user.id,
        zones: [],
        sealedToken: "sealed-access",
        sealedRefreshToken: "sealed-refresh",
        accessTokenExpiresAt: grant.expiresAt
      });
      expect(oauth.revoke).not.toHaveBeenCalled();
    });

    it("keeps the chosen domains the new authorization still reaches", async () => {
      const { service, complete, repository } = setup({ earlierZones: [ZONES[1], { id: "zone-gone", name: "example.com" }] });
      await service.start();

      await complete();

      expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ zones: [ZONES[1]] }));
    });

    it("works until half an hour after it was started", async () => {
      vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
      const { service, complete, oauth } = setup();
      await service.start();

      vi.setSystemTime(new Date("2027-01-01T00:29:59Z"));
      await complete();
      expect(oauth.exchangeCode).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date("2027-01-01T00:30:00Z"));
      await expect(complete()).rejects.toMatchObject({ status: 400, errorCode: "cloudflare_authorization_expired" });
      expect(oauth.exchangeCode).toHaveBeenCalledTimes(1);
    });

    it("is refused to anyone but the person who started it", async () => {
      const { service, complete, oauth, user } = setup();
      await service.start();
      user.id = faker.string.uuid();

      await expect(complete()).rejects.toMatchObject({
        status: 400,
        errorCode: "cloudflare_authorization_expired",
        message: expect.stringContaining("Start connecting again")
      });
      expect(oauth.exchangeCode).not.toHaveBeenCalled();
    });

    it("is refused for a state of another organization, opening nothing", async () => {
      const { service, cipher, oauth } = setup();

      await expect(service.complete({ code: CODE, state: "another-organization.sealed-state" })).rejects.toMatchObject({ status: 400 });

      expect(cipher.decrypt).not.toHaveBeenCalled();
      expect(oauth.exchangeCode).not.toHaveBeenCalled();
    });

    it("is refused for a state it can't open", async () => {
      const { complete, cipher, oauth } = setup();
      cipher.decrypt.mockRejectedValue(createError(500, { errorCode: SECRET_UNREADABLE_ERROR_CODE }));

      await expect(complete()).rejects.toMatchObject({ status: 400, errorCode: "cloudflare_authorization_expired" });
      expect(oauth.exchangeCode).not.toHaveBeenCalled();
    });

    it("doesn't blame the state for a key service that is down", async () => {
      const { complete, cipher } = setup();
      cipher.decrypt.mockRejectedValue(createError(503));

      await expect(complete()).rejects.toMatchObject({ status: 503 });
    });

    it("is refused when Cloudflare refuses the code", async () => {
      const { service, complete, oauth, repository } = setup();
      await service.start();
      oauth.exchangeCode.mockResolvedValue(undefined);

      await expect(complete()).rejects.toMatchObject({ status: 400, errorCode: "cloudflare_authorization_expired" });
      expect(repository.save).not.toHaveBeenCalled();
    });

    it("gives an authorization without domains up again", async () => {
      const { service, complete, oauth, client, repository, grant } = setup();
      await service.start();
      client.listAllZones.mockResolvedValue([]);

      await expect(complete()).rejects.toMatchObject({
        status: 422,
        errorCode: "cloudflare_no_domains",
        message: expect.stringContaining("no active domains")
      });
      expect(repository.save).not.toHaveBeenCalled();
      expect(oauth.revoke).toHaveBeenCalledWith(grant.refreshToken);
    });

    it("holds the organization while it stores the tokens", async () => {
      const { service, complete, organizationRepository, wasInTransaction, organizationId } = setup();
      await service.start();

      await complete();

      expect(organizationRepository.findOneByAndLock).toHaveBeenCalledWith({ id: organizationId, deletedAt: null }, { strength: "no key update" });
      expect(wasInTransaction).toEqual({ lock: true, lockConnection: true, seal: true, save: true });
    });

    it("stores nothing for an organization deleted meanwhile and gives the authorization up", async () => {
      const { service, complete, repository, access, oauth, organizationRepository, grant } = setup();
      await service.start();
      organizationRepository.findOneByAndLock.mockResolvedValue(undefined);

      await expect(complete()).rejects.toMatchObject({ status: 404 });

      expect(access.sealGrant).not.toHaveBeenCalled();
      expect(repository.save).not.toHaveBeenCalled();
      expect(oauth.revoke).toHaveBeenCalledWith(grant.refreshToken);
    });

    it("reports why it wasn't stored even when it can't be given up", async () => {
      const { service, complete, oauth, repository, logger, organizationId } = setup();
      await service.start();
      repository.save.mockRejectedValue(new Error("not stored"));
      const error = new Error("not revoked");
      oauth.revoke.mockRejectedValue(error);

      await expect(complete()).rejects.toThrow("not stored");
      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_AUTHORIZATION_NOT_REVOKED", organizationId, error });
    });
  });

  it("contacts nobody for a caller who may not connect", async () => {
    const { service, complete, authService, oauth, cipher, organizationId } = setup();
    authService.throwUnlessCan.mockImplementation(() => {
      throw createError(403);
    });

    await expect(service.start()).rejects.toMatchObject({ status: 403 });
    await expect(complete()).rejects.toMatchObject({ status: 403 });

    expect(authService.throwUnlessCan).toHaveBeenCalledWith("create", "CloudflareConnection", { organizationId });
    expect(cipher.encrypt).not.toHaveBeenCalled();
    expect(oauth.exchangeCode).not.toHaveBeenCalled();
  });

  it("answers not found outside an organization", async () => {
    const { service } = setup({ isOutsideOrganization: true });

    await expect(service.start()).rejects.toMatchObject({ status: 404, message: "Organization not found" });
  });

  function setup(input: { earlierZones?: CloudflareZone[]; isConfigured?: boolean; isOutsideOrganization?: boolean } = {}) {
    const context = createOrganizationContext();
    const { organizationId } = context;
    const user = mock<UserOutput>({ id: faker.string.uuid() });
    const grant = { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: addMinutes(new Date(), 60) };
    const connection = mock<CloudflareConnectionOutput>();
    const repository = mock<CloudflareConnectionRepository>();
    repository.accessibleBy.mockReturnValue(repository);
    repository.lockByOrganization.mockImplementation(async () => {
      wasInTransaction.lockConnection = isInTransaction;
      return input.earlierZones && mock<CloudflareConnectionOutput>({ zones: input.earlierZones });
    });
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
    const organizationRepository = mock<OrganizationRepository>();
    organizationRepository.findOneByAndLock.mockImplementation(async () => {
      wasInTransaction.lock = isInTransaction;
      return mock<OrganizationOutput>();
    });
    const oauth = mock<CloudflareOauthService>({ isConfigured: input.isConfigured ?? true });
    oauth.authorizeUrl.mockReturnValue("https://dash.cloudflare.com/authorize");
    oauth.exchangeCode.mockResolvedValue(grant);
    const client = mock<CloudflareClientService>();
    client.listAllZones.mockResolvedValue(ZONES);
    const access = mock<CloudflareAccessService>();
    access.sealGrant.mockImplementation(async () => {
      wasInTransaction.seal = isInTransaction;
      return { sealedToken: "sealed-access", sealedRefreshToken: "sealed-refresh", accessTokenExpiresAt: grant.expiresAt };
    });
    const cipher = mock<SecretCipherService>();
    cipher.encrypt.mockResolvedValue("sealed-state");
    cipher.decrypt.mockImplementation(async () => cipher.encrypt.mock.calls[0][1]);
    const authService = mock<AuthService>({ currentUser: user, ability: mock<AuthService["ability"]>() });
    const executionContextService = mock<ExecutionContextService>();
    executionContextService.get.mockReturnValue(input.isOutsideOrganization ? undefined : context);
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new CloudflareAuthorizationService(
      repository,
      oauth,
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
      complete: async () => await service.complete({ code: CODE, state: `${organizationId}.sealed-state` }),
      startedState: () => JSON.parse(cipher.encrypt.mock.calls[0][1]) as { userId: string; codeVerifier: string },
      repository,
      oauth,
      client,
      access,
      cipher,
      organizationRepository,
      wasInTransaction,
      authService,
      logger,
      user,
      grant,
      connection,
      organizationId
    };
  }
});
