import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { YearRecapSendRepository } from "./year-recap-send.repository";

import { seedUser } from "@test/seeders/db/user-with-wallet.seeder";

describe(YearRecapSendRepository.name, () => {
  it("claims a person's recap for a year once", async () => {
    const { repository, user } = await setup();
    const sentAt = new Date("2026-12-21T10:00:00.000Z");

    await expect(repository.claim(user.id, 2026, sentAt)).resolves.toBe(true);
    await expect(repository.claim(user.id, 2026, new Date())).resolves.toBe(false);
    await expect(repository.findSentAt(user.id, 2026)).resolves.toEqual(sentAt);
  });

  it("claims each year separately", async () => {
    const { repository, user } = await setup();

    await repository.claim(user.id, 2026, new Date());

    await expect(repository.claim(user.id, 2027, new Date())).resolves.toBe(true);
  });

  it("frees a released claim to be taken again, leaving the person's other years", async () => {
    const { repository, user } = await setup();
    await repository.claim(user.id, 2026, new Date());
    await repository.claim(user.id, 2027, new Date());

    await repository.release(user.id, 2026);

    await expect(repository.findSentAt(user.id, 2026)).resolves.toBeUndefined();
    await expect(repository.findSentAt(user.id, 2027)).resolves.toBeInstanceOf(Date);
    await expect(repository.claim(user.id, 2026, new Date())).resolves.toBe(true);
  });

  it("keeps one person's claim apart from another's", async () => {
    const { repository, user } = await setup();
    const other = await seedUser();
    await repository.claim(user.id, 2026, new Date());

    await expect(repository.claim(other.id, 2026, new Date())).resolves.toBe(true);
  });

  async function setup() {
    return { repository: container.resolve(YearRecapSendRepository), user: await seedUser() };
  }
});
