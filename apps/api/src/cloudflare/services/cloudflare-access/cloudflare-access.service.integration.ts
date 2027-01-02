import "@src/billing/services/remaining-credits/remaining-credits.service";

import { faker } from "@faker-js/faker";
import { addHours, subMinutes } from "date-fns";
import { container } from "tsyringe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CloudflareConnectionRepository } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import { TxService } from "@src/core";
import { NotificationHandler } from "@src/notifications/services/notification-handler/notification.handler";
import { CloudflareAccessService } from "./cloudflare-access.service";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { runAsUser, useJobWorkers } from "@test/services/job-queue-harness";

registerFakeSdlSecretsKms();

const jobWorkers = useJobWorkers(() => [container.resolve(NotificationHandler)]);

describe(CloudflareAccessService.name, () => {
  beforeAll(warmSealingKeyAsBootWould);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("spends a refresh token once however many ask for access at the same time", async () => {
    const { openToken, renew } = await setup();

    const tokens = await Promise.all(Array.from({ length: 4 }, openToken));

    expect(tokens).toEqual(Array(4).fill("access-2"));
    expect(renew.mock.calls).toEqual([["refresh-1"]]);
  });

  it("renews the next time with the refresh token Cloudflare gave last", async () => {
    const { openToken, renew, expireAccessToken } = await setup();

    await openToken();
    await expireAccessToken();
    await openToken();

    expect(renew.mock.calls).toEqual([["refresh-1"], ["refresh-2"]]);
  });

  it("keeps the renewed grant when the caller's own transaction rolls back", async () => {
    const { openToken, renew } = await setup();

    await expect(
      container.resolve(TxService).transaction(async () => {
        await openToken();
        throw new Error("rolled back");
      })
    ).rejects.toThrow("rolled back");

    expect(await openToken()).toBe("access-2");
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it("doesn't queue for long behind a renewal that Cloudflare keeps waiting", async () => {
    const { openToken, renew } = await setup();
    let answer = () => {};
    const hasAnswered = new Promise<void>(resolve => (answer = resolve));
    renew.mockImplementation(async () => {
      await hasAnswered;
      return undefined;
    });
    const waitingForCloudflare = openToken();
    await vi.waitFor(() => expect(renew).toHaveBeenCalled(), { timeout: 10_000 });

    await expect(openToken()).rejects.toMatchObject({ status: 503, errorCode: "cloudflare_connection_busy" });

    answer();
    expect(await waitingForCloudflare).toBeUndefined();
  });

  it("gives a connection that replaces another an id of its own", async () => {
    const { connectAgain, findConnection } = await setup();
    const earlier = await findConnection();

    await connectAgain();

    expect((await findConnection()).id).not.toBe(earlier.id);
  });

  it("remembers that Cloudflare withdrew the authorization", async () => {
    const { openToken, renew, findConnection } = await setup();
    renew.mockResolvedValue(undefined);

    expect(await openToken()).toBeUndefined();
    expect(await openToken()).toBeUndefined();

    expect(renew).toHaveBeenCalledTimes(1);
    expect(await findConnection()).toMatchObject({ refusedAt: expect.any(Date) });
  });

  async function setup() {
    await jobWorkers();
    const { user, wallet } = await seedUserWithWallet({ user: { email: faker.internet.email() } });
    const organizationId = wallet.organizationId!;
    const access = container.resolve(CloudflareAccessService);
    const repository = container.resolve(CloudflareConnectionRepository);
    const connect = async () =>
      await runAsUser(user, async () => {
        const grant = { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: subMinutes(new Date(), 1) };
        return await repository.save({ organizationId, connectedByUserId: user.id, zones: [], ...(await access.sealGrant(organizationId, grant)) });
      });
    await connect();
    let renewals = 1;
    const renew = vi.spyOn(container.resolve(CloudflareOauthService), "renew").mockImplementation(async () => {
      renewals += 1;
      return { accessToken: `access-${renewals}`, refreshToken: `refresh-${renewals}`, expiresAt: addHours(new Date(), 1) };
    });
    const findConnection = async () => (await repository.findOneBy({ organizationId }))!;

    return {
      renew,
      findConnection,
      connectAgain: connect,
      openToken: async () => await runAsUser(user, async () => await access.openToken(await findConnection())),
      expireAccessToken: async () => await repository.updateBy({ organizationId }, { accessTokenExpiresAt: subMinutes(new Date(), 1) })
    };
  }
});
