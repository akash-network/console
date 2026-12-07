import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { GrantMessageRepository } from "./grant-message.repository";

import { createAkashAddress, createAkashBlock, createAkashMessage, createTransaction } from "@test/seeders";
import { createAddressReferenceInDatabase } from "@test/seeders/address-reference.seeder";

const MSG_GRANT = "/cosmos.authz.v1beta1.MsgGrant";

describe(GrantMessageRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  describe("findBetweenHeights", () => {
    it("returns the grant messages in the range with the time of their block", async () => {
      const { repository } = setup();
      const height = aHeight();
      const grantedAt = new Date("2026-03-01T12:00:00.000Z");
      const data = Buffer.from("a grant");
      await seedMessage({ height, datetime: grantedAt, data });

      const messages = await repository.findBetweenHeights({ firstHeight: height - 10, lastHeight: height + 10 });

      expect(messages).toEqual([{ height, grantedAt, data }]);
    });

    it("includes the first and last height of the range and nothing outside it", async () => {
      const { repository } = setup();
      const firstHeight = aHeight();
      const lastHeight = firstHeight + 50;
      await Promise.all([firstHeight - 1, firstHeight, lastHeight, lastHeight + 1].map(height => seedMessage({ height })));

      const messages = await repository.findBetweenHeights({ firstHeight, lastHeight });

      expect(messages.map(message => message.height)).toEqual([firstHeight, lastHeight]);
    });

    it("orders the grants of one block by their place in it", async () => {
      const { repository } = setup();
      const height = aHeight();
      await createAkashBlock({ height });
      const [laterTransaction, earlierTransaction] = await Promise.all([
        createTransaction({ height, index: 7, hasProcessingError: false }),
        createTransaction({ height, index: 3, hasProcessingError: false })
      ]);
      await createAkashMessage({ txId: laterTransaction.id, height, type: MSG_GRANT, index: 0, data: Buffer.from("third") });
      await createAkashMessage({ txId: earlierTransaction.id, height, type: MSG_GRANT, index: 1, data: Buffer.from("second") });
      await createAkashMessage({ txId: earlierTransaction.id, height, type: MSG_GRANT, index: 0, data: Buffer.from("first") });

      const messages = await repository.findBetweenHeights({ firstHeight: height, lastHeight: height });

      expect(messages.map(message => Buffer.from(message.data).toString())).toEqual(["first", "second", "third"]);
    });

    it("leaves out messages that are not grants", async () => {
      const { repository } = setup();
      const height = aHeight();
      await seedMessage({ height, type: "/cosmos.authz.v1beta1.MsgRevoke" });

      const messages = await repository.findBetweenHeights({ firstHeight: height, lastHeight: height });

      expect(messages).toEqual([]);
    });

    it("leaves out the grants of a transaction that failed", async () => {
      const { repository } = setup();
      const height = aHeight();
      await seedMessage({ height, hasProcessingError: true });

      const messages = await repository.findBetweenHeights({ firstHeight: height, lastHeight: height });

      expect(messages).toEqual([]);
    });
  });

  describe("findFirstHeightOf", () => {
    it("returns the lowest height the address appears at", async () => {
      const { repository } = setup();
      const address = createAkashAddress();
      const height = aHeight();
      const first = await seedMessage({ height });
      const later = await seedMessage({ height: height + 20 });
      await createAddressReferenceInDatabase({ address, height: later.message.height, transactionId: later.transaction.id, messageId: later.message.id });
      await createAddressReferenceInDatabase({ address, height: first.message.height, transactionId: first.transaction.id, messageId: first.message.id });

      expect(await repository.findFirstHeightOf(address)).toBe(height);
    });

    it("returns nothing for an address that never appears", async () => {
      const { repository } = setup();

      expect(await repository.findFirstHeightOf(createAkashAddress())).toBeUndefined();
    });
  });

  function setup() {
    return { repository: container.resolve(GrantMessageRepository) };
  }
});

function aHeight() {
  return faker.number.int({ min: 100_000, max: 20_000_000 }) * 100;
}

async function seedMessage(input: { height: number; datetime?: Date; type?: string; hasProcessingError?: boolean; data?: Buffer }) {
  await createAkashBlock({ height: input.height, datetime: input.datetime });
  const transaction = await createTransaction({ height: input.height, hasProcessingError: input.hasProcessingError ?? false });
  const message = await createAkashMessage({ txId: transaction.id, height: input.height, type: input.type ?? MSG_GRANT, data: input.data });

  return { transaction, message };
}
