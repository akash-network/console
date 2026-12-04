import { AddressReference } from "@akashnetwork/database/dbSchemas/base";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { TransactionSignerRepository } from "./transaction-signer.repository";

import { createAkashAddress, createAkashBlock, createTransaction } from "@test/seeders";

describe(TransactionSignerRepository.name, () => {
  describe("findLatestIndexedHeight", () => {
    it("finds no height while no block is indexed", async () => {
      const { repository } = await setup();

      await expect(repository.findLatestIndexedHeight()).resolves.toBeUndefined();
    });

    it("finds the highest block the indexer has finished with, not one it is still working on", async () => {
      const { repository } = await setup();
      await createAkashBlock({ height: 100, isProcessed: true });
      await createAkashBlock({ height: 101, isProcessed: true });
      await createAkashBlock({ height: 102, isProcessed: false });

      await expect(repository.findLatestIndexedHeight()).resolves.toBe(101);
    });
  });

  describe("findSignedBetween", () => {
    it("finds each transaction above the first height and up to the last, with the wallet that signed it", async () => {
      const { repository, signTransactionAt } = await setup();
      const signer = createAkashAddress();
      await signTransactionAt(100, createAkashAddress());
      const afterFirstHeight = await signTransactionAt(101, signer);
      const atLastHeight = await signTransactionAt(105, signer);
      await signTransactionAt(106, signer);

      const signed = await repository.findSignedBetween({ afterHeight: 100, upToHeight: 105 });

      expect(signed.sort((a, b) => a.height - b.height)).toEqual([
        { hash: afterFirstHeight.hash, height: 101, signer },
        { hash: atLastHeight.hash, height: 105, signer }
      ]);
    });

    it("names the signer of a transaction and none of the other addresses it involves", async () => {
      const { repository, signTransactionAt } = await setup();
      const signer = createAkashAddress();
      const transaction = await signTransactionAt(200, signer);
      await AddressReference.create({ transactionId: transaction.id, address: createAkashAddress(), type: "Receiver", height: 200 });

      await expect(repository.findSignedBetween({ afterHeight: 199, upToHeight: 200 })).resolves.toEqual([{ hash: transaction.hash, height: 200, signer }]);
    });

    it("finds nothing in a range no transaction was signed in", async () => {
      const { repository, signTransactionAt } = await setup();
      await signTransactionAt(300, createAkashAddress());

      await expect(repository.findSignedBetween({ afterHeight: 300, upToHeight: 400 })).resolves.toEqual([]);
    });
  });

  async function setup() {
    await container.resolve(CHAIN_DB).query('TRUNCATE "block" CASCADE');

    const signTransactionAt = async (height: number, signer: string) => {
      await createAkashBlock({ height, isProcessed: true });
      const transaction = await createTransaction({ height });
      await AddressReference.create({ transactionId: transaction.id, address: signer, type: "Signer", height });

      return transaction;
    };

    return { repository: container.resolve(TransactionSignerRepository), signTransactionAt };
  }
});
