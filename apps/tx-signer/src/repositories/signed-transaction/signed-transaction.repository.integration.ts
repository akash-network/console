import { sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { mock } from "vitest-mock-extended";

import { signedTransactions } from "@src/model-schemas";
import { FundingControlsDatabase } from "@src/providers/funding-controls-database.provider";
import type { AppConfigService } from "@src/services/app-config/app-config.service";
import { SignedTransactionRepository } from "./signed-transaction.repository";

import { createAkashAddress } from "@test/seeders";
import { createTestDatabase } from "@test/services/test-database.service";

describe(SignedTransactionRepository.name, () => {
  const testDatabase = createTestDatabase();

  describe("record", () => {
    it("stores the hash with the wallet that signed it and the time the database stamped", async () => {
      const { repository, database } = await setup();
      const signerAddress = createAkashAddress();

      await repository.record(txHash(1), signerAddress);

      const rows = await database.orm.select().from(signedTransactions);
      expect(rows).toEqual([{ txHash: txHash(1), signerAddress, signedAt: expect.any(Date) }]);
      expect(Math.abs(rows[0].signedAt.getTime() - Date.now())).toBeLessThan(60_000);
    });

    it("keeps the first record of a hash it is told about twice", async () => {
      const { repository, database } = await setup();
      const firstSigner = createAkashAddress();

      await repository.record(txHash(1), firstSigner);
      await repository.record(txHash(1), createAkashAddress());

      await expect(database.orm.select().from(signedTransactions)).resolves.toEqual([
        { txHash: txHash(1), signerAddress: firstSigner, signedAt: expect.any(Date) }
      ]);
    });
  });

  describe("findRecorded", () => {
    it("answers only the hashes it holds among those asked about", async () => {
      const { repository } = await setup();
      await repository.record(txHash(1), createAkashAddress());
      await repository.record(txHash(2), createAkashAddress());
      await repository.record(txHash(3), createAkashAddress());

      const recorded = await repository.findRecorded([txHash(1), txHash(3), txHash(4)]);

      expect(recorded.sort()).toEqual([txHash(1), txHash(3)]);
    });

    it("answers nothing when it holds none of the hashes asked about", async () => {
      const { repository } = await setup();
      await repository.record(txHash(1), createAkashAddress());

      await expect(repository.findRecorded([txHash(2)])).resolves.toEqual([]);
    });
  });

  describe("deleteSignedBefore", () => {
    it("forgets what was signed longer ago than the days given and keeps the rest", async () => {
      const { repository, database } = await setup();
      await database.orm.insert(signedTransactions).values([
        { txHash: txHash(1), signerAddress: createAkashAddress(), signedAt: sql`now() - interval '31 days'` },
        { txHash: txHash(2), signerAddress: createAkashAddress(), signedAt: sql`now() - interval '29 days'` },
        { txHash: txHash(3), signerAddress: createAkashAddress() }
      ]);

      await repository.deleteSignedBefore(30);

      await expect(repository.findRecorded([txHash(1), txHash(2), txHash(3)]).then(hashes => hashes.sort())).resolves.toEqual([txHash(2), txHash(3)]);
    });
  });

  function txHash(seed: number): string {
    return seed.toString(16).toUpperCase().padStart(64, "0");
  }

  async function setup() {
    const config = mock<AppConfigService>();
    config.get.mockImplementation(((key: string) => {
      const values: Record<string, unknown> = { FUNDING_CONTROLS_POSTGRES_URL: testDatabase.url, FUNDING_CONTROLS_POSTGRES_MAX_CONNECTIONS: 2 };

      return values[key];
    }) as AppConfigService["get"]);
    const database = new FundingControlsDatabase(config);
    onTestFinished(() => database.dispose());
    await database.orm.delete(signedTransactions);

    return { repository: new SignedTransactionRepository(database), database };
  }
});
