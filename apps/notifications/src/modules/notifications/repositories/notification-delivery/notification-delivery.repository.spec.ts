import { faker } from "@faker-js/faker";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "bun:test";
import { subHours, subMinutes } from "date-fns";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { DRIZZLE_PROVIDER_TOKEN } from "@src/infrastructure/db/config/db.config";
import { register } from "@src/infrastructure/db/db.module";
import * as schema from "@src/modules/notifications/model-schemas";
import { type ClaimableBefore, NotificationDeliveryRepository } from "./notification-delivery.repository";

import { generateNotificationChannel } from "@test/seeders/notification-channel.seeder";
import { TestDatabaseService } from "@test/services/test-database.service";

describe(NotificationDeliveryRepository.name, () => {
  const testDbService = new TestDatabaseService(expect.getState().testPath!);

  beforeAll(async () => {
    await testDbService.setup();
  });

  afterAll(async () => {
    await testDbService.teardown();
  });

  describe("claim", () => {
    it("claims a delivery nobody claimed before", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const claimedAt = new Date();

      expect(await repository.claim({ ...delivery, claimedAt }, claimableBefore(claimedAt))).toBe(true);
      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt, sentAt: null }]);
    });

    it("refuses a delivery another attempt claimed a moment ago and leaves that claim alone", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const firstClaimedAt = subMinutes(now, 1);
      await repository.claim({ ...delivery, claimedAt: firstClaimedAt }, claimableBefore(firstClaimedAt));

      expect(await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now))).toBe(false);
      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt: firstClaimedAt, sentAt: null }]);
    });

    it("lets only one of two attempts racing for a delivery claim it", async () => {
      const { repository, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();

      const claims = await Promise.all([
        repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now)),
        repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now))
      ]);

      expect(claims.filter(Boolean)).toHaveLength(1);
    });

    it("takes over an unsent delivery whose claim was abandoned", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const abandonedAt = subMinutes(now, 3);
      await repository.claim({ ...delivery, claimedAt: abandonedAt }, claimableBefore(abandonedAt));

      expect(await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now))).toBe(true);
      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt: now, sentAt: null }]);
    });

    it("refuses a sent delivery however long ago its claim would have been abandoned", async () => {
      const { repository, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const sentClaim = { ...delivery, claimedAt: subMinutes(now, 3) };
      await repository.claim(sentClaim, claimableBefore(sentClaim.claimedAt));
      await repository.markSent(sentClaim, sentClaim.claimedAt);

      expect(await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now))).toBe(false);
    });

    it("claims a sent delivery again once it expired, as a delivery yet to be sent", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const expiredClaim = { ...delivery, claimedAt: subHours(now, 25) };
      await repository.claim(expiredClaim, claimableBefore(expiredClaim.claimedAt));
      await repository.markSent(expiredClaim, expiredClaim.claimedAt);

      expect(await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now))).toBe(true);
      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt: now, sentAt: null }]);
    });

    it("claims the same notification separately for each channel", async () => {
      const { repository, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const { notificationChannelId: otherChannelId } = await seedDelivery();
      const now = new Date();
      await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now));

      expect(await repository.claim({ ...delivery, notificationChannelId: otherChannelId, claimedAt: now }, claimableBefore(now))).toBe(true);
    });
  });

  describe("isSent", () => {
    it("tells a sent delivery from a claimed one and from one never claimed", async () => {
      const { repository, seedDelivery } = await setup();
      const [sent, claimed, unclaimed] = await Promise.all([seedDelivery(), seedDelivery(), seedDelivery()]);
      const claimedAt = new Date();
      await repository.claim({ ...sent, claimedAt }, claimableBefore(claimedAt));
      await repository.claim({ ...claimed, claimedAt }, claimableBefore(claimedAt));
      await repository.markSent({ ...sent, claimedAt }, new Date());

      expect(await Promise.all([repository.isSent(sent), repository.isSent(claimed), repository.isSent(unclaimed)])).toEqual([true, false, false]);
    });
  });

  describe("markSent", () => {
    it("stamps the delivery it holds and no other", async () => {
      const { repository, db, seedDelivery } = await setup();
      const [delivery, other] = await Promise.all([seedDelivery(), seedDelivery()]);
      const claimedAt = new Date();
      const sentAt = new Date(claimedAt.getTime() + 1_000);
      await repository.claim({ ...delivery, claimedAt }, claimableBefore(claimedAt));
      await repository.claim({ ...other, claimedAt }, claimableBefore(claimedAt));

      await repository.markSent({ ...delivery, claimedAt }, sentAt);

      expect(await db.select().from(schema.NotificationDelivery)).toEqual(
        expect.arrayContaining([
          { ...delivery, claimedAt, sentAt },
          { ...other, claimedAt, sentAt: null }
        ])
      );
    });

    it("leaves a delivery alone once another attempt took its claim over", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const abandonedClaim = { ...delivery, claimedAt: subMinutes(now, 3) };
      await repository.claim(abandonedClaim, claimableBefore(abandonedClaim.claimedAt));
      await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now));

      await repository.markSent(abandonedClaim, now);

      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt: now, sentAt: null }]);
    });
  });

  describe("release", () => {
    it("frees the delivery it holds for the next attempt and no other", async () => {
      const { repository, db, seedDelivery } = await setup();
      const [delivery, other] = await Promise.all([seedDelivery(), seedDelivery()]);
      const claimedAt = new Date();
      await repository.claim({ ...delivery, claimedAt }, claimableBefore(claimedAt));
      await repository.claim({ ...other, claimedAt }, claimableBefore(claimedAt));

      await repository.release({ ...delivery, claimedAt });

      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...other, claimedAt, sentAt: null }]);
      expect(await repository.claim({ ...delivery, claimedAt }, claimableBefore(claimedAt))).toBe(true);
    });

    it("leaves a delivery alone once another attempt took its claim over", async () => {
      const { repository, db, seedDelivery } = await setup();
      const delivery = await seedDelivery();
      const now = new Date();
      const abandonedClaim = { ...delivery, claimedAt: subMinutes(now, 3) };
      await repository.claim(abandonedClaim, claimableBefore(abandonedClaim.claimedAt));
      await repository.claim({ ...delivery, claimedAt: now }, claimableBefore(now));

      await repository.release(abandonedClaim);

      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...delivery, claimedAt: now, sentAt: null }]);
    });
  });

  describe("deleteClaimedBefore", () => {
    it("deletes the deliveries claimed before the cutoff and keeps the one claimed at it", async () => {
      const { repository, db, seedDelivery } = await setup();
      const [old, recent] = await Promise.all([seedDelivery(), seedDelivery()]);
      const cutoff = new Date();
      const oldClaimedAt = new Date(cutoff.getTime() - 1);
      await repository.claim({ ...old, claimedAt: oldClaimedAt }, claimableBefore(oldClaimedAt));
      await repository.claim({ ...recent, claimedAt: cutoff }, claimableBefore(cutoff));

      await repository.deleteClaimedBefore(cutoff);

      expect(await db.select().from(schema.NotificationDelivery)).toEqual([{ ...recent, claimedAt: cutoff, sentAt: null }]);
    });
  });

  it("drops a channel's deliveries along with the channel", async () => {
    const { repository, db, seedDelivery } = await setup();
    const delivery = await seedDelivery();
    const claimedAt = new Date();
    await repository.claim({ ...delivery, claimedAt }, claimableBefore(claimedAt));

    await db.delete(schema.NotificationChannel);

    expect(await db.select().from(schema.NotificationDelivery)).toEqual([]);
  });

  function claimableBefore(now: Date): ClaimableBefore {
    return { expiredBefore: subHours(now, 24), abandonedBefore: subMinutes(now, 2) };
  }

  async function setup() {
    const testModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), ...register(schema)],
      providers: [NotificationDeliveryRepository]
    }).compile();
    const db = testModule.get<NodePgDatabase<typeof schema>>(DRIZZLE_PROVIDER_TOKEN);
    await db.delete(schema.NotificationDelivery);
    onTestFinished(async () => {
      await testModule.get(DRIZZLE_PROVIDER_TOKEN).session.client.end();
      await testModule.close();
    });

    async function seedDelivery() {
      const [{ id: notificationChannelId }] = await db
        .insert(schema.NotificationChannel)
        .values(generateNotificationChannel({ isDefault: false }))
        .returning();

      return { notificationChannelId, notificationId: `creditsRunningLow.${faker.string.uuid()}` };
    }

    return { repository: testModule.get(NotificationDeliveryRepository), db, seedDelivery };
  }
});
