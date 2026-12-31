import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { YearRecapAudienceRepository } from "./year-recap-audience.repository";

import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";

describe(YearRecapAudienceRepository.name, () => {
  describe("findBuilderWallets", () => {
    it("returns the personal wallet of an account in good standing", async () => {
      const { repository } = setup();
      const { user, address } = await seedUserWithWallet();

      await expect(repository.findBuilderWallets()).resolves.toContainEqual({ userId: user.id, address });
    });

    it("leaves out abuse-locked wallets, wallets without an address and suspended or terminated accounts", async () => {
      const { repository } = setup();
      const locked = await seedUserWithWallet({ abuseLockedAt: new Date(), abuseLockedReason: "spam" });
      const unaddressed = await seedUserWithWallet({ address: null });
      const suspended = await seedUserWithWallet({ user: { accountStatus: "suspended" } });
      const terminated = await seedUserWithWallet({ user: { accountStatus: "terminated" } });

      const userIds = (await repository.findBuilderWallets()).map(wallet => wallet.userId);

      expect(userIds).not.toEqual(expect.arrayContaining([locked.user.id]));
      expect(userIds).not.toEqual(expect.arrayContaining([unaddressed.user.id]));
      expect(userIds).not.toEqual(expect.arrayContaining([suspended.user.id]));
      expect(userIds).not.toEqual(expect.arrayContaining([terminated.user.id]));
    });
  });

  describe("findUserIdsByEmails", () => {
    it("returns the accounts holding the given emails", async () => {
      const { repository } = setup();
      const [first, second] = await Promise.all([seedUser({ email: faker.internet.email() }), seedUser({ email: faker.internet.email() })]);
      await seedUser({ email: faker.internet.email() });

      const userIds = await repository.findUserIdsByEmails([first.email!, second.email!]);

      expect(userIds.sort()).toEqual([first.id, second.id].sort());
    });

    it("answers nothing for no emails", async () => {
      const { repository } = setup();

      await expect(repository.findUserIdsByEmails([])).resolves.toEqual([]);
    });
  });

  function setup() {
    return { repository: container.resolve(YearRecapAudienceRepository) };
  }
});
