import "@src/billing/services/remaining-credits/remaining-credits.service";

import { faker } from "@faker-js/faker";
import { addHours, subMinutes } from "date-fns";
import { container } from "tsyringe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CloudflareConnectionRepository } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { CloudflareAccessService } from "@src/cloudflare/services/cloudflare-access/cloudflare-access.service";
import { CloudflareOauthService } from "@src/cloudflare/services/cloudflare-oauth/cloudflare-oauth.service";
import { JOB_NAME } from "@src/core";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { NotificationHandler } from "@src/notifications/services/notification-handler/notification.handler";
import { RenewCloudflareAccessHandler } from "./renew-cloudflare-access.handler";
import { RENEW_CLOUDFLARE_ACCESS_KEY, RenewCloudflareAccess } from "./renew-cloudflare-access.job";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteCompletedJobs, deleteQueuedJobs, findJobRows, runAsUser, useJobWorkers } from "@test/services/job-queue-harness";

registerFakeSdlSecretsKms();

const jobWorkers = useJobWorkers(() => [container.resolve(RenewCloudflareAccessHandler), container.resolve(NotificationHandler)]);

describe(RenewCloudflareAccessHandler.name, () => {
  beforeAll(warmSealingKeyAsBootWould);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renews lapsed authorizations, tells the owner of a withdrawn one and carries on past a failure, run the way a worker runs it", async () => {
    const { run, seedConnection, findConnection, createNotification } = await setup();
    const unreachable = await seedConnection("unreachable");
    const withdrawn = await seedConnection("withdrawn");
    const lapsed = await seedConnection("lapsed");
    const fresh = await seedConnection("fresh", addHours(new Date(), 1));

    const renewed = await run();

    expect(renewed.sort()).toEqual(["lapsed", "unreachable", "withdrawn"]);
    expect((await findConnection(lapsed))?.accessTokenExpiresAt?.getTime()).toBeGreaterThan(Date.now());
    expect(await findConnection(unreachable)).toMatchObject({ refusedAt: null, accessTokenExpiresAt: unreachable.accessTokenExpiresAt });
    expect(await findConnection(fresh)).toMatchObject({ refusedAt: null, sealedToken: fresh.sealedToken });
    expect(await findConnection(withdrawn)).toMatchObject({ refusedAt: expect.any(Date) });
    await vi.waitFor(() => expect(createNotification).toHaveBeenCalled(), { timeout: 20_000 });
    expect(createNotification.mock.calls).toEqual([
      [
        expect.objectContaining({
          user: expect.objectContaining({ id: withdrawn.connectedByUserId }),
          payload: expect.objectContaining({ summary: "Akash Console can no longer update your domains" })
        })
      ]
    ]);

    expect(await run()).toEqual(["unreachable"]);
    expect(createNotification).toHaveBeenCalledTimes(1);
  });

  it("queues the next run for a day later", async () => {
    const { run } = await setup();

    await run();

    const [next] = await findJobRows(RenewCloudflareAccess[JOB_NAME], { singletonKey: RENEW_CLOUDFLARE_ACCESS_KEY, state: "created" });
    expect(new Date(next.start_after).getTime()).toBeGreaterThan(addHours(new Date(), 23).getTime());
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    const access = container.resolve(CloudflareAccessService);
    const repository = container.resolve(CloudflareConnectionRepository);
    const renew = vi.spyOn(container.resolve(CloudflareOauthService), "renew").mockImplementation(async refreshToken => {
      if (refreshToken === "unreachable") throw new Error("Cloudflare is unavailable");
      if (refreshToken === "withdrawn") return undefined;
      return { accessToken: "renewed", refreshToken: "renewed", expiresAt: addHours(new Date(), 1) };
    });
    const createNotification = vi.spyOn(container.resolve(NotificationService), "createNotification").mockResolvedValue(undefined);

    return {
      createNotification,
      findConnection: async ({ id }: { id: string }) => await repository.findById(id),
      seedConnection: async (refreshToken: string, expiresAt = subMinutes(new Date(), 1)) => {
        const { user, wallet } = await seedUserWithWallet({ user: { email: faker.internet.email() } });
        const organizationId = wallet.organizationId!;
        return await runAsUser(user, async () => {
          const sealed = await access.sealGrant(organizationId, { accessToken: "current", refreshToken, expiresAt });
          return await repository.save({ organizationId, connectedByUserId: user.id, zones: [], ...sealed });
        });
      },
      run: async () => {
        renew.mockClear();
        await deleteQueuedJobs(RenewCloudflareAccess[JOB_NAME]);
        await deleteCompletedJobs(RenewCloudflareAccess[JOB_NAME]);
        await enqueue(new RenewCloudflareAccess(), { singletonKey: RENEW_CLOUDFLARE_ACCESS_KEY });
        await startWorkers();
        await vi.waitFor(async () => expect(await findJobRows(RenewCloudflareAccess[JOB_NAME], { state: "completed" })).toHaveLength(1), { timeout: 20_000 });
        return renew.mock.calls.map(([refreshToken]) => refreshToken);
      }
    };
  }
});
