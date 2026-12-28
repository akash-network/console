import { faker } from "@faker-js/faker";
import { addHours, subDays } from "date-fns";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { UserRepository } from "@src/user/repositories/user/user.repository";
import { UserSignInRepository } from "@src/user/repositories/user-sign-in/user-sign-in.repository";
import { SignInHistoryService } from "@src/user/services/sign-in-history/sign-in-history.service";
import { PurgeExpiredSignInsHandler } from "./purge-expired-sign-ins.handler";
import { PURGE_EXPIRED_SIGN_INS_BATCH_SIZE, PURGE_EXPIRED_SIGN_INS_KEY, PurgeExpiredSignIns } from "./purge-expired-sign-ins.job";

import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const jobWorkers = useJobWorkers(() => [container.resolve(PurgeExpiredSignInsHandler)]);

const RETENTION_DAYS = 30;

describe(PurgeExpiredSignInsHandler.name, () => {
  it("deletes every sign-in older than the retention window, a backlog past one batch included", async () => {
    const { seedSignIns, purge, signInsOf } = await setup();
    const user = await seedUser();
    await seedSignIns({ userId: user.id, daysAgo: RETENTION_DAYS + 1, count: PURGE_EXPIRED_SIGN_INS_BATCH_SIZE + 1 });
    const [recent] = await seedSignIns({ userId: user.id, daysAgo: RETENTION_DAYS - 1 });

    await purge();

    expect(await signInsOf(user.id)).toEqual([recent]);
  });

  it.each(["suspended", "terminated"] as const)("keeps every sign-in of a %s account whatever its age", async accountStatus => {
    const { seedSignIns, purge, signInsOf } = await setup();
    const user = await seedUser({ accountStatus });
    const [old] = await seedSignIns({ userId: user.id, daysAgo: RETENTION_DAYS * 4 });

    await purge();

    expect(await signInsOf(user.id)).toEqual([old]);
  });

  it("queues one purge a day ahead however many sign-ins follow", async () => {
    const { signIn } = await setup();

    await signIn();
    await signIn();

    const queued = await findJobRows(PurgeExpiredSignIns[JOB_NAME], { singletonKey: PURGE_EXPIRED_SIGN_INS_KEY, state: "created" });
    expect(queued).toHaveLength(1);
    expect(new Date(queued[0].start_after).getTime()).toBeGreaterThan(addHours(new Date(), 23).getTime());
    expect(queued[0]).toMatchObject({ retry_limit: 5, retry_backoff: true, retry_delay: 60, retry_delay_max: 3600 });
  });

  it("keeps each sign-in of an account apart and erases them with the account", async () => {
    const { signInsOf } = await setup();
    const history = container.resolve(SignInHistoryService);
    const user = await seedUser();
    const first = { ip: faker.internet.ipv4(), location: { countryCode: "FR", regionCode: "IDF" } };
    const second = { ip: faker.internet.ipv6(), location: { countryCode: "CA", regionCode: undefined } };

    await history.record({ userId: user.id, ...first });
    await history.record({ userId: user.id, ...second });

    const signIns = await signInsOf(user.id);
    expect(signIns).toHaveLength(2);
    expect(signIns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ip: first.ip, countryCode: "FR", regionCode: "IDF" }),
        expect.objectContaining({ ip: second.ip, countryCode: "CA", regionCode: null })
      ])
    );

    await container.resolve(UserRepository).deleteById(user.id);

    expect(await signInsOf(user.id)).toEqual([]);
  });

  async function setup() {
    const { enqueue, startWorkers } = await jobWorkers();
    const signIns = container.resolve(UserSignInRepository);

    async function seedSignIns({ userId, daysAgo, count = 1 }: { userId: string; daysAgo: number; count?: number }) {
      const createdAt = subDays(new Date(), daysAgo);
      return await container
        .resolve<ApiPgDatabase>(POSTGRES_DB)
        .insert(resolveTable("UserSignIns"))
        .values(Array.from({ length: count }, () => ({ userId, ip: faker.internet.ip(), countryCode: "FR", createdAt })))
        .returning();
    }

    async function purge() {
      const singletonKey = faker.string.uuid();
      await enqueue(new PurgeExpiredSignIns(), { singletonKey });
      await startWorkers();
      await expectJobCompleted(PurgeExpiredSignIns[JOB_NAME], { singletonKey });
    }

    async function signIn() {
      const user = await seedUser();
      await container.resolve(SignInHistoryService).record({ userId: user.id, ip: faker.internet.ip(), location: undefined });
    }

    return { seedSignIns, purge, signIn, signInsOf: async (userId: string) => await signIns.find({ userId }) };
  }
});
