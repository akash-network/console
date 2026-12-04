import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { SignedTransactionAuditCursors } from "@src/billing/model-schemas";
import { POSTGRES_DB } from "@src/core/providers";
import { SignedTransactionAuditCursorRepository } from "./signed-transaction-audit-cursor.repository";

describe(SignedTransactionAuditCursorRepository.name, () => {
  it("finds no height for a network that was never compared", async () => {
    const { repository, network } = setup();

    await expect(repository.findHeight(network)).resolves.toBeUndefined();
  });

  it("finds the height saved for a network", async () => {
    const { repository, network } = setup();

    await repository.saveHeight(network, 25_000_000);

    await expect(repository.findHeight(network)).resolves.toBe(25_000_000);
  });

  it("replaces the height saved before and stamps when it did", async () => {
    const { repository, network, readUpdatedAt } = setup();
    await repository.saveHeight(network, 100);
    await container
      .resolve(POSTGRES_DB)
      .update(SignedTransactionAuditCursors)
      .set({ updatedAt: new Date("2026-01-01T00:00:00.000Z") })
      .where(eq(SignedTransactionAuditCursors.network, network));

    await repository.saveHeight(network, 250);

    await expect(repository.findHeight(network)).resolves.toBe(250);
    expect((await readUpdatedAt()).getTime()).toBeGreaterThan(new Date("2026-06-01T00:00:00.000Z").getTime());
  });

  it("keeps the height of each network apart", async () => {
    const { repository, network } = setup();
    const otherNetwork = `net-${faker.string.alphanumeric(12)}`;

    await repository.saveHeight(network, 100);
    await repository.saveHeight(otherNetwork, 900);

    await expect(repository.findHeight(network)).resolves.toBe(100);
    await expect(repository.findHeight(otherNetwork)).resolves.toBe(900);
  });

  function setup() {
    const network = `net-${faker.string.alphanumeric(12)}`;
    const readUpdatedAt = async () => {
      const [cursor] = await container
        .resolve(POSTGRES_DB)
        .select({ updatedAt: SignedTransactionAuditCursors.updatedAt })
        .from(SignedTransactionAuditCursors)
        .where(eq(SignedTransactionAuditCursors.network, network));

      return cursor.updatedAt;
    };

    return { repository: container.resolve(SignedTransactionAuditCursorRepository), network, readUpdatedAt };
  }
});
