import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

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

  function setup() {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const deliveriesTable = resolveTable("GithubWebhookDeliveries");

    async function findDeliveries(id: string) {
      return await db.select().from(deliveriesTable).where(eq(deliveriesTable.id, id));
    }

    return {
      repository: container.resolve(GithubWebhookDeliveryRepository),
      delivery: { id: faker.string.uuid(), event: faker.helpers.arrayElement(["push", "installation"]) },
      findDeliveries
    };
  }
});
