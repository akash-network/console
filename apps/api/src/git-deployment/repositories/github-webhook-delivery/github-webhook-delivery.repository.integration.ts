import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { TxService } from "@src/core/services/tx/tx.service";
import { GithubWebhookDeliveryRepository } from "./github-webhook-delivery.repository";

describe(GithubWebhookDeliveryRepository.name, () => {
  describe("recordOnce", () => {
    it("records a delivery the first time and refuses it after", async () => {
      const { repository, delivery, findDeliveries } = setup();

      const first = await repository.recordOnce(delivery);
      const second = await repository.recordOnce(delivery);

      expect([first, second]).toEqual([true, false]);
      expect(await findDeliveries(delivery.id)).toEqual([{ ...delivery, createdAt: expect.any(Date) }]);
    });

    it("records one of two copies of a delivery arriving together", async () => {
      const { repository, delivery, findDeliveries } = setup();

      const results = await Promise.all([repository.recordOnce(delivery), repository.recordOnce(delivery)]);

      expect(results.sort()).toEqual([false, true]);
      expect(await findDeliveries(delivery.id)).toHaveLength(1);
    });

    it("forgets a delivery recorded in a transaction that rolled back", async () => {
      const { repository, delivery, findDeliveries } = setup();
      const txService = container.resolve(TxService);

      await expect(
        txService.transaction(async () => {
          await repository.recordOnce(delivery);
          throw new Error("The push could not be handled");
        })
      ).rejects.toThrow("The push could not be handled");

      expect(await findDeliveries(delivery.id)).toEqual([]);
      expect(await repository.recordOnce(delivery)).toBe(true);
    });
  });

  describe("deleteRecordedBefore", () => {
    it("deletes deliveries recorded before the cutoff and keeps the later ones", async () => {
      const { repository, findDeliveries, seedDelivery } = setup();
      const cutoff = new Date("2026-12-01T12:00:00.000Z");
      const old = await seedDelivery(new Date("2026-12-01T11:59:59.999Z"));
      const atCutoff = await seedDelivery(cutoff);
      const recent = await seedDelivery(new Date("2026-12-02T00:00:00.000Z"));

      await repository.deleteRecordedBefore(cutoff);

      expect(await findDeliveries(old.id)).toEqual([]);
      expect(await findDeliveries(atCutoff.id)).toHaveLength(1);
      expect(await findDeliveries(recent.id)).toHaveLength(1);
    });
  });

  function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const deliveriesTable = resolveTable("GithubWebhookDeliveries");

    async function findDeliveries(id: string) {
      return await db.select().from(deliveriesTable).where(eq(deliveriesTable.id, id));
    }

    async function seedDelivery(createdAt: Date) {
      const [row] = await db.insert(deliveriesTable).values({ id: faker.string.uuid(), event: "push", createdAt }).returning();
      return row;
    }

    return {
      seedDelivery,
      repository: container.resolve(GithubWebhookDeliveryRepository),
      delivery: { id: faker.string.uuid(), event: faker.helpers.arrayElement(["push", "installation"]) },
      findDeliveries
    };
  }
});
