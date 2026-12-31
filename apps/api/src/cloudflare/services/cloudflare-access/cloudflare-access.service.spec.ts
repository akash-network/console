import { addMinutes } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type {
  CloudflareConnectionOutput,
  CloudflareConnectionRepository
} from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import type { CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import type { CloudflareRefusalNotifierService } from "@src/cloudflare/services/cloudflare-refusal-notifier/cloudflare-refusal-notifier.service";
import type { TxService } from "@src/core";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import { CloudflareAccessService } from "./cloudflare-access.service";

const ORGANIZATION_ID = "org-1";
const TOKEN_BINDING = { org: ORGANIZATION_ID, purpose: "cloudflare_token" };
const REFRESH_BINDING = { org: ORGANIZATION_ID, purpose: "cloudflare_refresh_token" };

describe(CloudflareAccessService.name, () => {
  it("opens an API token as it is", async () => {
    const { service, cipher, oauth, connection } = setup({ stored: { sealedRefreshToken: null, accessTokenExpiresAt: null } });

    expect(await service.openToken(connection)).toBe("opened:sealed-token");

    expect(cipher.decrypt).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID }, "sealed-token", TOKEN_BINDING);
    expect(oauth.renew).not.toHaveBeenCalled();
  });

  it("opens an access token that lasts more than two minutes without renewing it", async () => {
    const { service, repository, oauth, connection } = setup({ stored: { accessTokenExpiresAt: addMinutes(new Date(), 3) } });

    expect(await service.openToken(connection)).toBe("opened:sealed-token");

    expect(repository.lockByOrganization).not.toHaveBeenCalled();
    expect(oauth.renew).not.toHaveBeenCalled();
  });

  it("renews an access token about to run out and keeps the new pair sealed", async () => {
    const { service, repository, cipher, oauth, connection, grant } = setup({ stored: { accessTokenExpiresAt: addMinutes(new Date(), 1) } });

    expect(await service.openToken(connection)).toBe(grant.accessToken);

    expect(repository.lockByOrganization).toHaveBeenCalledWith(ORGANIZATION_ID);
    expect(cipher.decrypt).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID }, "sealed-refresh", REFRESH_BINDING);
    expect(oauth.renew).toHaveBeenCalledWith("opened:sealed-refresh");
    expect(cipher.encrypt.mock.calls).toEqual([
      [{ organizationId: ORGANIZATION_ID }, grant.accessToken, TOKEN_BINDING],
      [{ organizationId: ORGANIZATION_ID }, grant.refreshToken, REFRESH_BINDING]
    ]);
    expect(repository.updateById).toHaveBeenCalledWith(connection.id, {
      sealedToken: "sealed:cloudflare_token",
      sealedRefreshToken: "sealed:cloudflare_refresh_token",
      accessTokenExpiresAt: grant.expiresAt
    });
  });

  it("takes the token another renewal stored while it waited for its turn", async () => {
    const { service, oauth, connection } = setup({ locked: { sealedToken: "sealed-by-another", accessTokenExpiresAt: addMinutes(new Date(), 60) } });

    expect(await service.openToken(connection)).toBe("opened:sealed-by-another");

    expect(oauth.renew).not.toHaveBeenCalled();
  });

  it.each([
    { change: "was removed", locked: null },
    { change: "was refused", locked: { refusedAt: new Date() } },
    { change: "was replaced by an API token", locked: { id: "connection-2", sealedRefreshToken: null, accessTokenExpiresAt: null } },
    { change: "was replaced by another authorization", locked: { id: "connection-2" } }
  ])("opens nothing when the connection $change while it waited", async ({ locked }) => {
    const { service, oauth, cipher, connection } = setup({ locked });

    expect(await service.openToken(connection)).toBeUndefined();

    expect(oauth.renew).not.toHaveBeenCalled();
    expect(cipher.decrypt).not.toHaveBeenCalled();
  });

  it("opens an API token until it expires", async () => {
    const lasting = setup({ stored: { sealedRefreshToken: null, accessTokenExpiresAt: null, tokenExpiresAt: addMinutes(new Date(), 1) } });
    expect(await lasting.service.openToken(lasting.connection)).toBe("opened:sealed-token");

    const expired = setup({ stored: { sealedRefreshToken: null, accessTokenExpiresAt: null, tokenExpiresAt: addMinutes(new Date(), -1) } });
    expect(await expired.service.openToken(expired.connection)).toBeUndefined();
    expect(expired.cipher.decrypt).not.toHaveBeenCalled();
  });

  it("records that Cloudflare withdrew the authorization and tells its owners", async () => {
    const { service, repository, refusalNotifier, logger, connection } = setup({ isWithdrawn: true });

    expect(await service.openToken(connection)).toBeUndefined();

    expect(repository.updateById).toHaveBeenCalledWith(connection.id, { refusedAt: expect.any(Date) });
    expect(refusalNotifier.notify).toHaveBeenCalledWith(expect.objectContaining({ id: connection.id, organizationId: ORGANIZATION_ID }));
    expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_AUTHORIZATION_REFUSED", organizationId: ORGANIZATION_ID });
  });

  it("asks Cloudflare nothing more for an authorization already refused", async () => {
    const { service, repository, cipher, connection } = setup({ stored: { refusedAt: new Date() } });

    expect(await service.openToken(connection)).toBeUndefined();

    expect(repository.lockByOrganization).not.toHaveBeenCalled();
    expect(cipher.decrypt).not.toHaveBeenCalled();
  });

  it("changes nothing and tells nobody while Cloudflare can't be reached", async () => {
    const { service, repository, refusalNotifier, oauth, connection } = setup();
    oauth.renew.mockRejectedValue(new Error("unavailable"));

    await expect(service.openToken(connection)).rejects.toThrow("unavailable");

    expect(repository.updateById).not.toHaveBeenCalled();
    expect(refusalNotifier.notify).not.toHaveBeenCalled();
  });

  describe("giveUp", () => {
    it("revokes the authorization on Cloudflare", async () => {
      const { service, oauth, cipher, connection } = setup();

      await service.giveUp(connection);

      expect(cipher.decrypt).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID }, "sealed-refresh", REFRESH_BINDING);
      expect(oauth.revoke).toHaveBeenCalledWith("opened:sealed-refresh");
    });

    it("has nothing to revoke for an API token", async () => {
      const { service, oauth, cipher, connection } = setup({ stored: { sealedRefreshToken: null } });

      await service.giveUp(connection);

      expect(cipher.decrypt).not.toHaveBeenCalled();
      expect(oauth.revoke).not.toHaveBeenCalled();
    });

    it("doesn't fail when Cloudflare can't be reached", async () => {
      const { service, oauth, logger, connection } = setup();
      const error = new Error("unavailable");
      oauth.revoke.mockRejectedValue(error);

      await service.giveUp(connection);

      expect(logger.warn).toHaveBeenCalledWith({ event: "CLOUDFLARE_AUTHORIZATION_NOT_REVOKED", organizationId: ORGANIZATION_ID, error });
    });
  });

  function setup(input: { stored?: Partial<CloudflareConnectionOutput>; locked?: Partial<CloudflareConnectionOutput> | null; isWithdrawn?: boolean } = {}) {
    const connection: CloudflareConnectionOutput = {
      id: "connection-1",
      organizationId: ORGANIZATION_ID,
      connectedByUserId: "user-1",
      sealedToken: "sealed-token",
      zones: [],
      tokenExpiresAt: null,
      sealedRefreshToken: "sealed-refresh",
      accessTokenExpiresAt: addMinutes(new Date(), -1),
      refusedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...input.stored
    };
    const grant = { accessToken: "access-2", refreshToken: "refresh-2", expiresAt: addMinutes(new Date(), 60) };
    const repository = mock<CloudflareConnectionRepository>();
    repository.lockByOrganization.mockResolvedValue(input.locked === null ? undefined : { ...connection, ...input.locked });
    const oauth = mock<CloudflareOauthService>();
    oauth.renew.mockResolvedValue(input.isWithdrawn ? undefined : grant);
    const cipher = mock<SecretCipherService>();
    cipher.decrypt.mockImplementation(async (_owner, sealed) => `opened:${sealed}`);
    cipher.encrypt.mockImplementation(async (_owner, _value, { purpose }) => `sealed:${purpose}`);
    const txService = mock<TxService>();
    txService.outsideTransaction.mockImplementation(async cb => await cb());
    txService.transaction.mockImplementation(async cb => await cb());
    const refusalNotifier = mock<CloudflareRefusalNotifierService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const service = new CloudflareAccessService(
      repository,
      oauth,
      cipher,
      txService,
      refusalNotifier,
      vi.fn<CreateLogger>(() => logger)
    );

    return { service, repository, oauth, cipher, refusalNotifier, logger, connection, grant };
  }
});
