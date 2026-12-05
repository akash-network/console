import { faker } from "@faker-js/faker";
import subDays from "date-fns/subDays";
import subMinutes from "date-fns/subMinutes";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { StripeTransactionRepository } from "@src/billing/repositories/stripe-transaction/stripe-transaction.repository";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import { type UserOutput, UserRepository } from "@src/user/repositories";
import { UserWalletRepository } from "./user-wallet.repository";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedPersonalOrganizationOf } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

const RECOVERY_WINDOWS = { confirmWindowMinutes: 30, resendCooldownHours: 168 };

describe(UserWalletRepository.name, () => {
  describe("getOrCreate", () => {
    it("returns the user's wallet while the request runs in an organization the wallet is not filed in", async () => {
      const { userWalletRepository, executionContextService, user, wallet } = await setup();

      const result = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext());
        return await userWalletRepository.getOrCreate({ userId: user.id });
      });

      expect(result).toEqual({ wallet: expect.objectContaining({ id: wallet.id }), isNew: false });
    });

    it("records the seed version a new wallet is made from, and leaves the one an existing wallet has", async () => {
      const { userWalletRepository, userRepository } = await setup();
      const newUser = await userRepository.create({ userId: faker.string.uuid() });
      await seedPersonalOrganizationOf(newUser);

      const created = await userWalletRepository.getOrCreate({ userId: newUser.id, seedVersion: "v3" });
      const again = await userWalletRepository.getOrCreate({ userId: newUser.id, seedVersion: "v4" });

      expect(created).toMatchObject({ isNew: true, wallet: { seedVersion: "v3" } });
      expect(again).toMatchObject({ isNew: false, wallet: { id: created.wallet.id, seedVersion: "v3" } });
    });

    it("makes a wallet from seed v2 when no version is named", async () => {
      const { userWalletRepository, userRepository } = await setup();
      const newUser = await userRepository.create({ userId: faker.string.uuid() });
      await seedPersonalOrganizationOf(newUser);

      const { wallet } = await userWalletRepository.getOrCreate({ userId: newUser.id });

      expect(wallet.seedVersion).toBe("v2");
    });
  });

  describe("findSigningSeedById", () => {
    it("returns the seed version each wallet records, with no hold", async () => {
      const { userWalletRepository, wallet } = await setup();
      const madeFromNewSeed = await createWalletOfAnotherUser({ seedVersion: "v3" });

      await expect(userWalletRepository.findSigningSeedById(wallet.id)).resolves.toEqual({ seedVersion: "v2", seedMoveHeldSince: null });
      await expect(userWalletRepository.findSigningSeedById(madeFromNewSeed.id)).resolves.toEqual({ seedVersion: "v3", seedMoveHeldSince: null });
    });

    it("returns nothing for a wallet that does not exist", async () => {
      const { userWalletRepository } = await setup();

      await expect(userWalletRepository.findSigningSeedById(2_000_000_000)).resolves.toBeUndefined();
    });

    it("returns the seed of a wallet the caller has no ability to read", async () => {
      const { userWalletRepository, executionContextService, wallet } = await setup();

      const signingSeed = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext());
        return await userWalletRepository.findSigningSeedById(wallet.id);
      });

      expect(signingSeed).toEqual({ seedVersion: "v2", seedMoveHeldSince: null });
    });
  });

  describe("holdForSeedMove", () => {
    it("holds the wallet from now on, and only that wallet", async () => {
      const { userWalletRepository, wallet } = await setup();
      const otherWallet = await createWalletOfAnotherUser();
      const before = Date.now();

      const heldSince = (await userWalletRepository.holdForSeedMove(wallet.id)) as Date;

      expect(Math.abs(heldSince.getTime() - before)).toBeLessThan(60_000);
      await expect(userWalletRepository.findSigningSeedById(wallet.id)).resolves.toEqual({ seedVersion: "v2", seedMoveHeldSince: heldSince });
      await expect(userWalletRepository.findSigningSeedById(otherWallet.id)).resolves.toEqual({ seedVersion: "v2", seedMoveHeldSince: null });
    });

    it("keeps the time of a hold that is already there", async () => {
      const { userWalletRepository, wallet } = await setup();
      const first = await userWalletRepository.holdForSeedMove(wallet.id);
      await new Promise(resolve => setTimeout(resolve, 20));

      await expect(userWalletRepository.holdForSeedMove(wallet.id)).resolves.toEqual(first);
    });

    it("returns nothing for a wallet that does not exist", async () => {
      const { userWalletRepository } = await setup();

      await expect(userWalletRepository.holdForSeedMove(2_000_000_000)).resolves.toBeUndefined();
    });
  });

  describe("releaseSeedMoveHold", () => {
    it("ends the hold and leaves the address and seed as they were", async () => {
      const { userWalletRepository, wallet } = await setup();
      await userWalletRepository.holdForSeedMove(wallet.id);

      await userWalletRepository.releaseSeedMoveHold(wallet.id);

      await expect(userWalletRepository.findById(wallet.id)).resolves.toMatchObject({ address: wallet.address, seedVersion: "v2", seedMoveHeldSince: null });
    });

    it("leaves the hold of another wallet in place", async () => {
      const { userWalletRepository, wallet } = await setup();
      const otherWallet = await createWalletOfAnotherUser();
      const otherHeldSince = await userWalletRepository.holdForSeedMove(otherWallet.id);

      await userWalletRepository.releaseSeedMoveHold(wallet.id);

      await expect(userWalletRepository.findSigningSeedById(otherWallet.id)).resolves.toEqual({ seedVersion: "v2", seedMoveHeldSince: otherHeldSince });
    });
  });

  describe("switchSeed", () => {
    it("gives the wallet its new address and seed and ends the hold in one write", async () => {
      const { userWalletRepository, wallet } = await setup();
      const address = createAkashAddress();
      await userWalletRepository.holdForSeedMove(wallet.id);

      const switched = await userWalletRepository.switchSeed(wallet.id, { fromAddress: wallet.address as string, address, seedVersion: "v3" });

      expect(switched).toBe(true);
      await expect(userWalletRepository.findById(wallet.id)).resolves.toMatchObject({ address, seedVersion: "v3", seedMoveHeldSince: null });
    });

    it("changes nothing when the wallet is no longer on the address the move read", async () => {
      const { userWalletRepository, wallet } = await setup();
      const heldSince = await userWalletRepository.holdForSeedMove(wallet.id);

      const switched = await userWalletRepository.switchSeed(wallet.id, {
        fromAddress: createAkashAddress(),
        address: createAkashAddress(),
        seedVersion: "v3"
      });

      expect(switched).toBe(false);
      await expect(userWalletRepository.findById(wallet.id)).resolves.toMatchObject({
        address: wallet.address,
        seedVersion: "v2",
        seedMoveHeldSince: heldSince
      });
    });

    it("leaves every other wallet as it was", async () => {
      const { userWalletRepository, wallet } = await setup();
      const otherWallet = await createWalletOfAnotherUser();
      const otherAddress = createAkashAddress();
      await userWalletRepository.updateById(otherWallet.id, { address: otherAddress });

      await userWalletRepository.switchSeed(wallet.id, { fromAddress: wallet.address as string, address: createAkashAddress(), seedVersion: "v3" });

      await expect(userWalletRepository.findById(otherWallet.id)).resolves.toMatchObject({ address: otherAddress, seedVersion: "v2" });
    });
  });

  describe("claimActivation", () => {
    it("claims activation exactly once across concurrent attempts", async () => {
      const { userWalletRepository, wallet } = await setup();

      const results = await Promise.all(Array.from({ length: 5 }, () => userWalletRepository.claimActivation(wallet.id)));

      const claimed = results.filter(Boolean);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]?.activatedAt).toBeInstanceOf(Date);
    });

    it("returns undefined when the wallet is already activated", async () => {
      const { userWalletRepository, wallet } = await setup();

      const first = await userWalletRepository.claimActivation(wallet.id);
      const second = await userWalletRepository.claimActivation(wallet.id);

      expect(first?.activatedAt).toBeInstanceOf(Date);
      expect(second).toBeUndefined();
    });

    it("claims again after activation is unset", async () => {
      const { userWalletRepository, wallet } = await setup();

      const first = await userWalletRepository.claimActivation(wallet.id);
      await userWalletRepository.updateById(wallet.id, { activatedAt: null });
      const second = await userWalletRepository.claimActivation(wallet.id);

      expect(first?.activatedAt).toBeInstanceOf(Date);
      expect(second?.activatedAt).toBeInstanceOf(Date);
    });
  });

  describe("clearCreditsLowNotifiedIfRecoveryConfirmed", () => {
    it("clears the notified stamp once credits have read sufficient for the whole window", async () => {
      const { userWalletRepository, wallet } = await setup({
        creditsLowNotifiedAt: subDays(new Date(), 8),
        creditsSufficientSince: subMinutes(new Date(), 31),
        creditsLowSince: subMinutes(new Date(), 120)
      });

      const isCleared = await userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS);

      const updated = await userWalletRepository.findById(wallet.id);
      expect(isCleared).toBe(true);
      expect(updated?.creditsLowNotifiedAt).toBeNull();
      expect(updated?.creditsSufficientSince).toBeNull();
      expect(updated?.creditsLowSince).toBeNull();
    });

    it("keeps the notified stamp while the email went out inside the resend cooldown", async () => {
      const creditsLowNotifiedAt = subMinutes(new Date(), 90);
      const { userWalletRepository, wallet } = await setup({
        creditsLowNotifiedAt,
        creditsSufficientSince: subMinutes(new Date(), 31)
      });

      const isCleared = await userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS);

      const updated = await userWalletRepository.findById(wallet.id);
      expect(isCleared).toBe(false);
      expect(updated?.creditsLowNotifiedAt).toEqual(creditsLowNotifiedAt);
    });

    it("keeps the notified stamp while the window has not elapsed", async () => {
      const creditsLowNotifiedAt = subDays(new Date(), 8);
      const { userWalletRepository, wallet } = await setup({
        creditsLowNotifiedAt,
        creditsSufficientSince: subMinutes(new Date(), 5)
      });

      const isCleared = await userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS);

      const updated = await userWalletRepository.findById(wallet.id);
      expect(isCleared).toBe(false);
      expect(updated?.creditsLowNotifiedAt).toEqual(creditsLowNotifiedAt);
    });

    it("keeps the notified stamp when no recovery has been recorded", async () => {
      const { userWalletRepository, wallet } = await setup({ creditsLowNotifiedAt: subMinutes(new Date(), 90) });

      const isCleared = await userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS);

      expect(isCleared).toBe(false);
    });

    it("reports no clear when the wallet was never notified", async () => {
      const { userWalletRepository, wallet } = await setup({ creditsSufficientSince: subMinutes(new Date(), 90) });

      const isCleared = await userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS);

      expect(isCleared).toBe(false);
    });

    it("clears exactly once across concurrent attempts", async () => {
      const { userWalletRepository, wallet } = await setup({
        creditsLowNotifiedAt: subDays(new Date(), 8),
        creditsSufficientSince: subMinutes(new Date(), 31)
      });

      const results = await Promise.all(
        Array.from({ length: 5 }, () => userWalletRepository.clearCreditsLowNotifiedIfRecoveryConfirmed(wallet.id, RECOVERY_WINDOWS))
      );

      expect(results.filter(Boolean)).toHaveLength(1);
    });
  });

  describe("isCreditsLowConfirmed", () => {
    it("confirms once credits have read low for the whole window", async () => {
      const { userWalletRepository, wallet } = await setup({ creditsLowSince: subMinutes(new Date(), 31) });

      expect(await userWalletRepository.isCreditsLowConfirmed(wallet.id, 30)).toBe(true);
    });

    it("withholds confirmation while the window has not elapsed", async () => {
      const { userWalletRepository, wallet } = await setup({ creditsLowSince: subMinutes(new Date(), 5) });

      expect(await userWalletRepository.isCreditsLowConfirmed(wallet.id, 30)).toBe(false);
    });

    it("withholds confirmation when no low reading has been recorded", async () => {
      const { userWalletRepository, wallet } = await setup();

      expect(await userWalletRepository.isCreditsLowConfirmed(wallet.id, 30)).toBe(false);
    });

    it("withholds confirmation when the wallet was already notified", async () => {
      const { userWalletRepository, wallet } = await setup({
        creditsLowNotifiedAt: subMinutes(new Date(), 90),
        creditsLowSince: subMinutes(new Date(), 91)
      });

      expect(await userWalletRepository.isCreditsLowConfirmed(wallet.id, 30)).toBe(false);
    });

    it("confirms immediately when the window is disabled", async () => {
      const { userWalletRepository, wallet } = await setup({ creditsLowSince: new Date() });

      expect(await userWalletRepository.isCreditsLowConfirmed(wallet.id, 0)).toBe(true);
    });
  });

  describe("findByAddresses", () => {
    it("returns every wallet matching the given addresses", async () => {
      const first = await setup();
      const second = await setup();

      const wallets = await first.userWalletRepository.findByAddresses([first.wallet.address as string, second.wallet.address as string]);

      expect(wallets.map(wallet => wallet.address).sort()).toEqual([first.wallet.address, second.wallet.address].sort());
    });

    it("skips addresses that have no wallet", async () => {
      const { userWalletRepository, wallet } = await setup();

      const wallets = await userWalletRepository.findByAddresses([wallet.address as string, createAkashAddress()]);

      expect(wallets).toHaveLength(1);
      expect(wallets[0].address).toBe(wallet.address);
    });

    it("returns nothing when given no addresses", async () => {
      const { userWalletRepository } = await setup();

      expect(await userWalletRepository.findByAddresses([])).toEqual([]);
    });
  });

  describe("lockForAbuse", () => {
    it("zeroes both allowances, ends the trial and stamps the lock in one write", async () => {
      const { userWalletRepository, wallet } = await setup();
      await userWalletRepository.updateById(wallet.id, { deploymentAllowance: 1_000_000, feeAllowance: 500_000, isTrialing: true });

      await userWalletRepository.lockForAbuse(wallet.id, "workload_abuse");

      const locked = await userWalletRepository.findById(wallet.id);
      expect(locked).toMatchObject({ deploymentAllowance: 0, feeAllowance: 0, isTrialing: false, abuseLockedReason: "workload_abuse" });
      expect(locked?.abuseLockedAt).toBeInstanceOf(Date);
    });
  });

  describe("clearAbuseLock", () => {
    it("removes the lock and its reason without touching the allowances", async () => {
      const { userWalletRepository, wallet } = await setup();
      await userWalletRepository.lockForAbuse(wallet.id, "workload_abuse");

      await expect(userWalletRepository.clearAbuseLock(wallet.id)).resolves.toBe(true);

      expect(await userWalletRepository.findById(wallet.id)).toMatchObject({
        abuseLockedAt: null,
        abuseLockedReason: null,
        deploymentAllowance: 0,
        feeAllowance: 0,
        isTrialing: false
      });
    });

    it("reports no clear for a wallet that holds no lock", async () => {
      const { userWalletRepository, wallet } = await setup();

      await expect(userWalletRepository.clearAbuseLock(wallet.id)).resolves.toBe(false);
    });
  });

  describe("findDrainingWallets", () => {
    it("leaves a wallet locked for abuse out of the fee refill", async () => {
      const { userWalletRepository, wallet } = await setup();
      const { wallet: lockedWallet } = await setup();
      await userWalletRepository.updateById(wallet.id, { activatedAt: new Date(), feeAllowance: 0, isTrialing: false });
      await userWalletRepository.updateById(lockedWallet.id, { activatedAt: new Date(), feeAllowance: 0, isTrialing: false });
      await userWalletRepository.lockForAbuse(lockedWallet.id, "workload_abuse");

      const draining = await userWalletRepository.findDrainingWallets({ fee: 1_000, trialExpirationDays: 30 });

      const ids = draining.map(candidate => candidate.id);
      expect(ids).toContain(wallet.id);
      expect(ids).not.toContain(lockedWallet.id);
    });

    it("leaves a terminated user's wallet out of the fee refill", async () => {
      const { userWalletRepository, wallet } = await setup();
      const { userRepository, wallet: terminatedWallet, user: terminatedUser } = await setup();
      for (const id of [wallet.id, terminatedWallet.id]) {
        await userWalletRepository.updateById(id, { activatedAt: new Date(), feeAllowance: 0, isTrialing: false });
      }
      await userRepository.updateById(terminatedUser.id, { accountStatus: "terminated" });

      const draining = await userWalletRepository.findDrainingWallets({ fee: 1_000, trialExpirationDays: 30 });

      const ids = draining.map(candidate => candidate.id);
      expect(ids).toContain(wallet.id);
      expect(ids).not.toContain(terminatedWallet.id);
    });

    it("refills a team organization's wallet but not a wallet left without user or organization", async () => {
      const { userWalletRepository, wallet: ownerless, user: deletedUser } = await setup();
      const { organization, user } = await seedOrganizationWithOwner();
      const { wallet: teamWallet } = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });
      await container.resolve(UserRepository).deleteById(deletedUser.id);
      await userWalletRepository.detachFromOrganization(ownerless.id);
      for (const id of [ownerless.id, teamWallet.id]) {
        await userWalletRepository.updateById(id, { activatedAt: new Date(), feeAllowance: 0, address: createAkashAddress() });
      }

      const draining = await userWalletRepository.findDrainingWallets({ fee: 1_000, trialExpirationDays: 30 });

      const ids = draining.map(candidate => candidate.id);
      expect(ids).toContain(teamWallet.id);
      expect(ids).not.toContain(ownerless.id);
    });
  });

  describe("isEligibleForFeeRefill", () => {
    it("accepts the wallets the scheduled refill tops up, whatever their fee allowance", async () => {
      const { userWalletRepository, wallet: paying } = await setup();
      const { wallet: inTrial } = await setup();
      const { organization, user } = await seedOrganizationWithOwner();
      const { wallet: team } = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });
      await userWalletRepository.updateById(paying.id, { activatedAt: subDays(new Date(), 90), feeAllowance: 5_000_000, isTrialing: false });
      await userWalletRepository.updateById(inTrial.id, { activatedAt: subDays(new Date(), 29), isTrialing: true });
      await userWalletRepository.updateById(team.id, { activatedAt: new Date() });

      for (const { id } of [paying, inTrial, team]) {
        await expect(userWalletRepository.isEligibleForFeeRefill(id, { trialExpirationDays: 30 })).resolves.toBe(true);
      }
    });

    it("refuses the wallets the scheduled refill skips", async () => {
      const { userWalletRepository, wallet: unactivated } = await setup();
      const { wallet: locked } = await setup();
      const { wallet: pastTrial } = await setup();
      const { wallet: ownerless, user: deletedUser } = await setup();
      const { organization, user } = await seedOrganizationWithOwner();
      const { wallet: unfundedTeam } = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });
      await userWalletRepository.updateById(unactivated.id, { activatedAt: null, isTrialing: true });
      await userWalletRepository.updateById(locked.id, { activatedAt: new Date(), isTrialing: true });
      await userWalletRepository.lockForAbuse(locked.id, "workload_abuse");
      await userWalletRepository.updateById(pastTrial.id, { activatedAt: subDays(new Date(), 31), isTrialing: true });
      await userWalletRepository.updateById(ownerless.id, { activatedAt: new Date(), isTrialing: false });
      await container.resolve(UserRepository).deleteById(deletedUser.id);
      await userWalletRepository.detachFromOrganization(ownerless.id);
      await userWalletRepository.updateById(unfundedTeam.id, { activatedAt: null });

      const { userRepository, wallet: terminated, user: terminatedUser } = await setup();
      await userWalletRepository.updateById(terminated.id, { activatedAt: new Date(), isTrialing: false });
      await userRepository.updateById(terminatedUser.id, { accountStatus: "terminated" });

      for (const { id } of [unactivated, locked, pastTrial, ownerless, unfundedTeam, terminated]) {
        await expect(userWalletRepository.isEligibleForFeeRefill(id, { trialExpirationDays: 30 })).resolves.toBe(false);
      }
    });
  });

  describe("payingUserCount", () => {
    it("counts paying users, not team organizations' wallets", async () => {
      const { userWalletRepository, wallet } = await setup();
      const before = await userWalletRepository.payingUserCount();
      const { organization, user } = await seedOrganizationWithOwner();
      await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });
      await userWalletRepository.updateById(wallet.id, { isTrialing: false });

      expect(await userWalletRepository.payingUserCount()).toBe(before + 1);
    });
  });

  describe("findOneUsedBy", () => {
    it("finds the user's own wallet without an organization context", async () => {
      const { userWalletRepository, wallet, user } = await setup();

      await expect(userWalletRepository.findOneUsedBy(user.id)).resolves.toMatchObject({ id: wallet.id });
    });

    it("finds the active team organization's wallet", async () => {
      const { userWalletRepository, user } = await setup();
      const { organization: team, user: teamOwner } = await seedOrganizationWithOwner();
      const { wallet: teamWallet } = await userWalletRepository.getOrCreateForOrganization({ organizationId: team.id, createdByUserId: teamOwner.id });

      const found = await inOrganization({ user, organizationId: team.id, organizationType: "team" }, () => userWalletRepository.findOneUsedBy(user.id));

      expect(found).toMatchObject({ id: teamWallet.id, userId: null });
    });

    it("finds no wallet for another user than the one the request is authenticated as", async () => {
      const { userWalletRepository, user } = await setup();
      const { user: otherUser } = await setup();
      const { organization: team, user: teamOwner } = await seedOrganizationWithOwner();
      await userWalletRepository.getOrCreateForOrganization({ organizationId: team.id, createdByUserId: teamOwner.id });

      const found = await inOrganization({ user, organizationId: team.id, organizationType: "team" }, () => userWalletRepository.findOneUsedBy(otherUser.id));

      expect(found).toBeUndefined();
    });

    it("finds the personal wallet when the personal organization is active", async () => {
      const { userWalletRepository, wallet, user } = await setup();
      const personal = await seedPersonalOrganizationOf(user);

      const found = await inOrganization({ user, organizationId: personal.id, organizationType: "personal" }, () =>
        userWalletRepository.findOneUsedBy(user.id)
      );

      expect(found).toMatchObject({ id: wallet.id, userId: user.id, organizationId: personal.id });
    });
  });

  describe("getOrCreateForOrganization", () => {
    it("returns the organization's wallet again instead of creating a second one", async () => {
      const { userWalletRepository } = await setup();
      const { organization, user } = await seedOrganizationWithOwner();

      const first = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });
      const second = await userWalletRepository.getOrCreateForOrganization({ organizationId: organization.id, createdByUserId: user.id });

      expect(first).toMatchObject({ isNew: true, wallet: { userId: null, organizationId: organization.id, createdByUserId: user.id, isTrialing: false } });
      expect(second).toEqual({ isNew: false, wallet: first.wallet });
    });

    it("records the seed version a new organization wallet is made from, and v2 when none is named", async () => {
      const { userWalletRepository } = await setup();
      const [named, unnamed] = [await seedOrganizationWithOwner(), await seedOrganizationWithOwner()];

      const fromNamedSeed = await userWalletRepository.getOrCreateForOrganization({
        organizationId: named.organization.id,
        createdByUserId: named.user.id,
        seedVersion: "v3"
      });
      const fromDefaultSeed = await userWalletRepository.getOrCreateForOrganization({
        organizationId: unnamed.organization.id,
        createdByUserId: unnamed.user.id
      });

      expect(fromNamedSeed.wallet.seedVersion).toBe("v3");
      expect(fromDefaultSeed.wallet.seedVersion).toBe("v2");
    });
  });

  describe("detachFromOrganization", () => {
    it("keeps the wallet row with its id and address once its deleted owner's organization lets go of it", async () => {
      const { userRepository, userWalletRepository, wallet, user } = await setup();
      await userRepository.deleteById(user.id);

      await userWalletRepository.detachFromOrganization(wallet.id);

      await expect(userWalletRepository.findById(wallet.id)).resolves.toMatchObject({
        id: wallet.id,
        address: wallet.address,
        userId: null,
        organizationId: null
      });
    });

    it("refuses to let go of a wallet whose owner still has an account", async () => {
      const { userWalletRepository, wallet } = await setup();

      await expect(userWalletRepository.detachFromOrganization(wallet.id)).rejects.toMatchObject({
        cause: { constraint_name: "user_wallets_organization_id_required_while_owned" }
      });
    });
  });

  describe("findLockableTrialWalletsByEmailDomain", () => {
    it("returns the trialing, unlocked, never-paid wallets on the domain", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      const target = await createWalletOnDomain({});
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([{ walletId: target.id, userId: target.userId }]);
    });

    it("returns every lockable wallet on the domain when no wallet is excluded", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      const first = await createWalletOnDomain({});
      const second = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { limit: 10 });

      expect(lockable).toEqual(
        expect.arrayContaining([
          { walletId: first.id, userId: first.userId },
          { walletId: second.id, userId: second.userId }
        ])
      );
      expect(lockable).toHaveLength(2);
    });

    it.each([
      { label: "already locked", overrides: { abuseLockedAt: new Date(), abuseLockedReason: "workload_abuse" } },
      { label: "no longer trialing", overrides: { isTrialing: false } }
    ])("excludes a wallet that is $label", async ({ overrides }) => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      await createWalletOnDomain(overrides);
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([]);
    });

    it("considers users' own wallets only, never the wallet of a team organization created by someone on the domain", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      const target = await createWalletOnDomain({});
      const { user: teamCreator, organization: team } = await seedOrganizationWithOwner({ user: { email: `${faker.string.alphanumeric(10)}@${domain}` } });
      await userWalletRepository.getOrCreateForOrganization({ organizationId: team.id, createdByUserId: teamCreator.id });
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([{ walletId: target.id, userId: target.userId }]);
    });

    it("excludes a wallet whose owner has ever paid", async () => {
      const { domain, createWalletOnDomain, userWalletRepository, stripeTransactionRepository } = await setupDomain();
      const paid = await createWalletOnDomain({});
      await stripeTransactionRepository.create({
        userId: paid.userId,
        organizationId: paid.organizationId!,
        type: "payment_intent",
        status: "succeeded",
        amount: 1000,
        currency: "usd"
      });
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([]);
    });

    it("still returns a wallet whose owner only ever received a manual credit", async () => {
      const { domain, createWalletOnDomain, userWalletRepository, stripeTransactionRepository } = await setupDomain();
      const comped = await createWalletOnDomain({});
      await stripeTransactionRepository.create({
        userId: comped.userId,
        organizationId: comped.organizationId!,
        type: "manual_credit",
        status: "succeeded",
        amount: 1000,
        currency: "usd"
      });
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([{ walletId: comped.id, userId: comped.userId }]);
    });

    it("excludes the wallet that triggered the block", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([]);
    });

    it("matches the domain part only, never a domain that merely contains it", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      await createWalletOnDomain({}, `x${domain}`);
      await createWalletOnDomain({}, `${domain}.attacker.net`);
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toEqual([]);
    });

    it("returns the wallets on subdomains of the domain", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      const onSubdomain = await createWalletOnDomain({}, `mail.${domain}`);
      const onNestedSubdomain = await createWalletOnDomain({}, `eu.mail.${domain}`);
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 10 });

      expect(lockable).toHaveLength(2);
      expect(lockable).toEqual(
        expect.arrayContaining([
          { walletId: onSubdomain.id, userId: onSubdomain.userId },
          { walletId: onNestedSubdomain.id, userId: onNestedSubdomain.userId }
        ])
      );
    });

    it("returns no more wallets than the limit allows", async () => {
      const { domain, createWalletOnDomain, userWalletRepository } = await setupDomain();
      await createWalletOnDomain({});
      await createWalletOnDomain({});
      await createWalletOnDomain({});
      const trigger = await createWalletOnDomain({});

      const lockable = await userWalletRepository.findLockableTrialWalletsByEmailDomain(domain, { excludeWalletId: trigger.id, limit: 2 });

      expect(lockable).toHaveLength(2);
    });
  });

  describe("findManagedIteratively", () => {
    it("yields every wallet that holds an address, in id order across batches", async () => {
      const { createWallet, collectYielded } = await setupManagedWallets();
      const first = await createWallet();
      const second = await createWallet();
      const third = await createWallet();

      const yielded = await collectYielded([first, second, third], 2);

      expect(yielded).toEqual([
        { id: first.id, address: first.address, userId: first.userId, organizationId: first.organizationId },
        { id: second.id, address: second.address, userId: second.userId, organizationId: second.organizationId },
        { id: third.id, address: third.address, userId: third.userId, organizationId: third.organizationId }
      ]);
    });

    it("leaves out a wallet that has no address yet, since it owns nothing on chain", async () => {
      const { createWallet, collectYielded } = await setupManagedWallets();
      const addressless = await createWallet({ withAddress: false });
      const managed = await createWallet();

      const yielded = await collectYielded([addressless, managed], 10);

      expect(yielded).toEqual([{ id: managed.id, address: managed.address, userId: managed.userId, organizationId: managed.organizationId }]);
    });

    it("caps every batch at the batch size", async () => {
      const { userWalletRepository, createWallet } = await setupManagedWallets();
      await createWallet();
      await createWallet();
      await createWallet();
      const sizes: number[] = [];

      for await (const batch of userWalletRepository.findManagedIteratively({ batchSize: 2 })) {
        sizes.push(batch.length);
      }

      expect(Math.max(...sizes)).toBeLessThanOrEqual(2);
    });
  });

  async function setupManagedWallets() {
    const userRepository = container.resolve(UserRepository);
    const userWalletRepository = container.resolve(UserWalletRepository);

    async function createWallet(input: { withAddress?: boolean } = {}) {
      const user = await userRepository.create({ userId: faker.string.uuid() });
      return await createOwnWallet(user, input.withAddress === false ? undefined : createAkashAddress());
    }

    async function collectYielded(wallets: { id: number }[], batchSize: number) {
      const ids = new Set(wallets.map(wallet => wallet.id));
      const yielded = [];

      for await (const batch of userWalletRepository.findManagedIteratively({ batchSize })) {
        yielded.push(...batch.filter(wallet => ids.has(wallet.id)));
      }

      return yielded;
    }

    return { userWalletRepository, createWallet, collectYielded };
  }

  async function setupDomain() {
    const userRepository = container.resolve(UserRepository);
    const userWalletRepository = container.resolve(UserWalletRepository);
    const stripeTransactionRepository = container.resolve(StripeTransactionRepository);
    const domain = `${faker.string.alphanumeric(16).toLowerCase()}.com`;

    async function createWalletOnDomain(overrides: Parameters<UserWalletRepository["updateById"]>[1], onDomain = domain) {
      const user = await userRepository.create({ userId: faker.string.uuid(), email: `${faker.string.alphanumeric(10)}@${onDomain}` });
      const created = await createOwnWallet(user, createAkashAddress());
      const wallet = await userWalletRepository.updateById(created.id, { isTrialing: true, abuseLockedAt: null, ...overrides }, { returning: true });
      return { ...wallet, userId: user.id };
    }

    return { domain, createWalletOnDomain, userRepository, userWalletRepository, stripeTransactionRepository };
  }

  async function createWalletOfAnotherUser(input: { seedVersion?: string } = {}) {
    const user = await container.resolve(UserRepository).create({ userId: faker.string.uuid() });
    await seedPersonalOrganizationOf(user);
    const { wallet } = await container.resolve(UserWalletRepository).getOrCreate({ userId: user.id, seedVersion: input.seedVersion });

    return wallet;
  }

  async function createOwnWallet(user: UserOutput, address: string | undefined) {
    const userWalletRepository = container.resolve(UserWalletRepository);
    await seedPersonalOrganizationOf(user);
    const { wallet } = await userWalletRepository.getOrCreate({ userId: user.id });

    return address ? await userWalletRepository.updateById(wallet.id, { address }, { returning: true }) : wallet;
  }

  async function inOrganization<R>(context: Partial<OrganizationContext> & { user: UserOutput }, run: () => Promise<R>): Promise<R> {
    const executionContextService = container.resolve(ExecutionContextService);
    const { user, ...organizationContext } = context;

    return await executionContextService.runWithContext(async () => {
      executionContextService.set("CURRENT_USER", user);
      executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext(organizationContext));
      return await run();
    });
  }

  async function setup(input: { creditsLowNotifiedAt?: Date; creditsSufficientSince?: Date; creditsLowSince?: Date } = {}) {
    const userRepository = container.resolve(UserRepository);
    const userWalletRepository = container.resolve(UserWalletRepository);

    const user = await userRepository.create({ userId: faker.string.uuid() });
    const created = await createOwnWallet(user, createAkashAddress());
    const wallet = await userWalletRepository.updateById(
      created.id,
      {
        creditsLowNotifiedAt: input.creditsLowNotifiedAt ?? null,
        creditsSufficientSince: input.creditsSufficientSince ?? null,
        creditsLowSince: input.creditsLowSince ?? null
      },
      { returning: true }
    );

    return { userRepository, userWalletRepository, executionContextService: container.resolve(ExecutionContextService), user, wallet };
  }
});
