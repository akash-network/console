import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { beforeAll, describe, expect, it } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { OwnerFreezeRepository } from "./owner-freeze.repository";

import { createAkashBlock, createAkashMessage, createTransaction } from "@test/seeders";

const MSG_FREEZE = "/akash.hold.v1.MsgFreeze";

describe(OwnerFreezeRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  describe("countBetweenHeights", () => {
    it("counts the successful freezes from the first height on", async () => {
      const { repository } = setup();
      const firstHeight = aHeight();
      await Promise.all([firstHeight, firstHeight + 7, firstHeight + 900].map(height => seedMessage({ height })));

      expect(await repository.countBetweenHeights({ firstHeight })).toBe(3);
    });

    it("includes the first and last height and nothing outside them", async () => {
      const { repository } = setup();
      const firstHeight = aHeight();
      const lastHeight = firstHeight + 50;
      await Promise.all([firstHeight - 1, firstHeight, lastHeight, lastHeight + 1].map(height => seedMessage({ height })));

      expect(await repository.countBetweenHeights({ firstHeight, lastHeight })).toBe(2);
    });

    it("counts each freeze of a block holding several", async () => {
      const { repository } = setup();
      const height = aHeight();
      await createAkashBlock({ height });
      const transactions = await Promise.all([
        createTransaction({ height, hasProcessingError: false }),
        createTransaction({ height, hasProcessingError: false })
      ]);
      await Promise.all(transactions.map(transaction => createAkashMessage({ txId: transaction.id, height, type: MSG_FREEZE })));

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(2);
    });

    it("leaves out messages that are not freezes", async () => {
      const { repository } = setup();
      const height = aHeight();
      await seedMessage({ height, type: "/cosmos.bank.v1beta1.MsgSend" });

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(0);
    });

    it("leaves out the freezes of a transaction that failed", async () => {
      const { repository } = setup();
      const height = aHeight();
      await seedMessage({ height, hasProcessingError: true });

      expect(await repository.countBetweenHeights({ firstHeight: height, lastHeight: height })).toBe(0);
    });

    it("counts none when no wallet froze itself", async () => {
      const { repository } = setup();

      expect(await repository.countBetweenHeights({ firstHeight: aHeight() })).toBe(0);
    });
  });

  function setup() {
    return { repository: container.resolve(OwnerFreezeRepository) };
  }
});

let nextHeightRange = faker.number.int({ min: 1_000, max: 9_000 });

function aHeight() {
  nextHeightRange += 1;

  return nextHeightRange * 100_000;
}

async function seedMessage(input: { height: number; type?: string; hasProcessingError?: boolean }) {
  await createAkashBlock({ height: input.height });
  const transaction = await createTransaction({ height: input.height, hasProcessingError: input.hasProcessingError ?? false });
  await createAkashMessage({ txId: transaction.id, height: input.height, type: input.type ?? MSG_FREEZE });
}
