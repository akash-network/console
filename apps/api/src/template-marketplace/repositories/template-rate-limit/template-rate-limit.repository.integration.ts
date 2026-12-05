import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { TxService } from "@src/core/services";
import type { RateLimitedTemplateAction } from "@src/template-marketplace/model-schemas/template-rate-limit-event/template-rate-limit-event.schema";
import { TemplateRateLimitRepository } from "./template-rate-limit.repository";

import { seedOrganization } from "@test/seeders/db/organization.seeder";
import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";

const HOUR = { windowSeconds: 3600 };

type SeededEvent = { action: RateLimitedTemplateAction; userId: string; organizationId: string; minutesAgo: number };

describe(TemplateRateLimitRepository.name, () => {
  describe("findSecondsUntilRoom", () => {
    it("finds room while fewer actions than the limit were recorded in the window", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([5, 10].map(minutesAgo => ({ action: "create", userId: user.id, organizationId: organization.id, minutesAgo })));

      expect(await repository.findSecondsUntilRoom("create", { userId: user.id }, { max: 3, ...HOUR })).toBeUndefined();
      expect(await repository.findSecondsUntilRoom("create", { organizationId: organization.id }, { max: 3, ...HOUR })).toBeUndefined();
    });

    it("answers the seconds until the oldest action counted against the limit leaves the window", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([5, 20, 50].map(minutesAgo => ({ action: "create", userId: user.id, organizationId: organization.id, minutesAgo })));

      expectAbout(await repository.findSecondsUntilRoom("create", { userId: user.id }, { max: 3, ...HOUR }), 10 * 60);
      expectAbout(await repository.findSecondsUntilRoom("create", { organizationId: organization.id }, { max: 2, ...HOUR }), 40 * 60);
    });

    it("counts neither actions older than the window, nor another action, nor those of another user or organization", async () => {
      const { repository, user, organization } = await setup();
      const [otherUser, otherOrganization] = await Promise.all([seedUser(), seedOrganization()]);
      await seedEvents([
        { action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 5 },
        { action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 61 },
        { action: "version", userId: user.id, organizationId: organization.id, minutesAgo: 1 },
        { action: "create", userId: otherUser.id, organizationId: otherOrganization.id, minutesAgo: 2 }
      ]);

      expect(await repository.findSecondsUntilRoom("create", { userId: user.id }, { max: 2, ...HOUR })).toBeUndefined();
      expect(await repository.findSecondsUntilRoom("create", { organizationId: organization.id }, { max: 2, ...HOUR })).toBeUndefined();
    });

    it("counts a user's actions across organizations and an organization's across users", async () => {
      const { repository, user, organization } = await setup();
      const [otherUser, otherOrganization] = await Promise.all([seedUser(), seedOrganization()]);
      await seedEvents([
        { action: "report", userId: user.id, organizationId: organization.id, minutesAgo: 30 },
        { action: "report", userId: user.id, organizationId: otherOrganization.id, minutesAgo: 10 },
        { action: "report", userId: otherUser.id, organizationId: organization.id, minutesAgo: 20 }
      ]);

      expectAbout(await repository.findSecondsUntilRoom("report", { userId: user.id }, { max: 2, ...HOUR }), 30 * 60);
      expectAbout(await repository.findSecondsUntilRoom("report", { organizationId: organization.id }, { max: 2, ...HOUR }), 30 * 60);
      expect(await repository.findSecondsUntilRoom("report", { userId: otherUser.id }, { max: 2, ...HOUR })).toBeUndefined();
    });

    it("counts with a window other than an hour", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([5, 20].map(minutesAgo => ({ action: "publish", userId: user.id, organizationId: organization.id, minutesAgo })));

      expect(await repository.findSecondsUntilRoom("publish", { userId: user.id }, { max: 2, windowSeconds: 10 * 60 })).toBeUndefined();
      expectAbout(await repository.findSecondsUntilRoom("publish", { userId: user.id }, { max: 1, windowSeconds: 10 * 60 }), 5 * 60);
    });

    it("answers at least one second for an action about to leave the window", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([{ action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 3599 / 60 }]);

      expect(await repository.findSecondsUntilRoom("create", { userId: user.id }, { max: 1, ...HOUR })).toBe(1);
    });
  });

  describe("when the user or the organization of an action is deleted", () => {
    it("keeps counting the action against the organization after its user is deleted", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([{ action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 30 }]);

      await db()
        .delete(resolveTable("Users"))
        .where(eq(resolveTable("Users").id, user.id));

      expectAbout(await repository.findSecondsUntilRoom("create", { organizationId: organization.id }, { max: 1, ...HOUR }), 30 * 60);
    });

    it("keeps counting the action against the user after its organization is deleted", async () => {
      const { repository, user, organization } = await setup();
      await seedEvents([{ action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 30 }]);

      await db()
        .delete(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").id, organization.id));

      expectAbout(await repository.findSecondsUntilRoom("create", { userId: user.id }, { max: 1, ...HOUR }), 30 * 60);
    });
  });

  describe("record", () => {
    it("counts the action from the moment it is recorded, inside the surrounding transaction", async () => {
      const { repository, user, organization } = await setup();

      const secondsUntilRoom = await container.resolve(TxService).transaction(async () => {
        await repository.record("version", { userId: user.id, organizationId: organization.id });

        return await repository.findSecondsUntilRoom("version", { organizationId: organization.id }, { max: 1, ...HOUR });
      });

      expectAbout(secondsUntilRoom, 60 * 60);
    });

    it("leaves no record behind when the surrounding transaction rolls back", async () => {
      const { repository, user, organization } = await setup();
      const rollback = new Error("rollback");

      await expect(
        container.resolve(TxService).transaction(async () => {
          await repository.record("create", { userId: user.id, organizationId: organization.id });
          throw rollback;
        })
      ).rejects.toBe(rollback);

      expect(await findEventsOf(organization.id)).toEqual([]);
    });
  });

  describe("pruneOutsideWindow", () => {
    it("drops the organization's records of the action older than the window and keeps every other record", async () => {
      const { repository, user, organization } = await setup();
      const otherOrganization = await seedOrganization();
      await seedEvents([
        { action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 61 },
        { action: "create", userId: user.id, organizationId: organization.id, minutesAgo: 59 },
        { action: "version", userId: user.id, organizationId: organization.id, minutesAgo: 61 },
        { action: "create", userId: user.id, organizationId: otherOrganization.id, minutesAgo: 61 }
      ]);

      await repository.pruneOutsideWindow("create", organization.id, HOUR.windowSeconds);

      expect(await findEventsOf(organization.id)).toEqual([
        { action: "create", minutesAgo: 59 },
        { action: "version", minutesAgo: 61 }
      ]);
      expect(await findEventsOf(otherOrganization.id)).toEqual([{ action: "create", minutesAgo: 61 }]);
    });

    it("drops the expired records of the action left by deleted organizations", async () => {
      const { repository, user, organization } = await setup();
      const deletedOrganization = await seedOrganization();
      await seedEvents([
        { action: "create", userId: user.id, organizationId: deletedOrganization.id, minutesAgo: 61 },
        { action: "create", userId: user.id, organizationId: deletedOrganization.id, minutesAgo: 59 }
      ]);
      await db()
        .delete(resolveTable("Organizations"))
        .where(eq(resolveTable("Organizations").id, deletedOrganization.id));

      await repository.pruneOutsideWindow("create", organization.id, HOUR.windowSeconds);

      expect(await findEventsOf({ userId: user.id })).toEqual([{ action: "create", minutesAgo: 59 }]);
    });
  });

  function expectAbout(seconds: number | undefined, expected: number) {
    expect(seconds).toBeGreaterThan(expected - 30);
    expect(seconds).toBeLessThanOrEqual(expected + 1);
  }

  function db() {
    return container.resolve<ApiPgDatabase>(POSTGRES_DB);
  }

  async function seedEvents(events: SeededEvent[]) {
    await db()
      .insert(resolveTable("TemplateRateLimitEvents"))
      .values(events.map(({ minutesAgo, ...event }) => ({ ...event, happenedAt: sql`now() - make_interval(secs => ${minutesAgo * 60})` })));
  }

  async function findEventsOf(scope: string | { userId: string }) {
    const events = resolveTable("TemplateRateLimitEvents");
    const rows = await db()
      .select({ action: events.action, minutesAgo: sql<string>`round(extract(epoch from now() - ${events.happenedAt}) / 60)` })
      .from(events)
      .where(typeof scope === "string" ? eq(events.organizationId, scope) : eq(events.userId, scope.userId))
      .orderBy(events.action, events.happenedAt);

    return rows.map(row => ({ action: row.action, minutesAgo: Number(row.minutesAgo) }));
  }

  async function setup() {
    const [user, organization] = await Promise.all([seedUser(), seedOrganization()]);

    return { repository: container.resolve(TemplateRateLimitRepository), user, organization };
  }
});
