import { createMongoAbility, ForbiddenError } from "@casl/ability";
import { faker } from "@faker-js/faker";
import subDays from "date-fns/subDays";
import subHours from "date-fns/subHours";
import { container } from "tsyringe";
import { afterEach, describe, expect, it } from "vitest";

import { UserWalletRepository } from "@src/billing/repositories";
import { UserRepository } from "./user.repository";

import { seedOrganization } from "@test/seeders/db/organization.seeder";
import { seedOwnWalletOf, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";

describe(UserRepository.name, () => {
  describe("markAsActive", () => {
    it("updates lastActiveAt when last active longer ago than throttle", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: hoursAgo(1) });

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60 });

      const updated = await userRepository.findById(user.id);
      expect(new Date(updated!.lastActiveAt!).getTime()).toBeGreaterThan(new Date(user.lastActiveAt!).getTime());
    });

    it("does not update lastActiveAt when recently active", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: new Date() });

      const before = await userRepository.findById(user.id);

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 3600 });

      const after = await userRepository.findById(user.id);
      expect(after!.lastActiveAt).toEqual(before!.lastActiveAt);
    });

    it("updates lastActiveAt when it is null", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: null });

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60 });

      const updated = await userRepository.findById(user.id);
      expect(updated!.lastActiveAt).not.toBeNull();
    });

    it("updates lastIp when provided", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: hoursAgo(1) });
      const ip = faker.internet.ip();

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60, ip });

      const updated = await userRepository.findById(user.id);
      expect(updated!.lastIp).toBe(ip);
    });

    it("updates lastFingerprint when provided", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: hoursAgo(1) });
      const fingerprint = faker.string.alphanumeric(32);

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60, fingerprint });

      const updated = await userRepository.findById(user.id);
      expect(updated!.lastFingerprint).toBe(fingerprint);
    });

    it("updates lastBrowserId when provided, and keeps it through activity that carries none", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser({ lastActiveAt: hoursAgo(1) });
      const browserId = faker.string.uuid();

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60, browserId });
      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 0 });

      const updated = await userRepository.findById(user.id);
      expect(updated!.lastBrowserId).toBe(browserId);
    });

    it("does not update lastIp when not provided", async () => {
      const { userRepository, createTestUser } = setup();
      const existingIp = faker.internet.ip();
      const user = await createTestUser({ lastActiveAt: hoursAgo(1), lastIp: existingIp });

      await userRepository.markAsActive(user.id, { throttleTimeSeconds: 60 });

      const updated = await userRepository.findById(user.id);
      expect(updated!.lastIp).toBe(existingIp);
    });
  });

  describe("upsertOnExternalIdConflict", () => {
    it("returns wasInserted true when the external user id is new", async () => {
      const { userRepository, trackForCleanup } = setup();

      const { user, wasInserted } = await userRepository.upsertOnExternalIdConflict(newUserInput());
      trackForCleanup(user.id);

      expect(wasInserted).toBe(true);
    });

    it("returns wasInserted false when the external user id already exists", async () => {
      const { userRepository, trackForCleanup } = setup();
      const input = newUserInput();

      const first = await userRepository.upsertOnExternalIdConflict(input);
      trackForCleanup(first.user.id);

      const second = await userRepository.upsertOnExternalIdConflict({ ...input, email: faker.internet.email() });

      expect(first.wasInserted).toBe(true);
      expect(second.wasInserted).toBe(false);
      expect(second.user.id).toBe(first.user.id);
    });

    it("reports the address as changed only on the sign-in that replaces it", async () => {
      const { userRepository, trackForCleanup } = setup();
      const input = newUserInput();
      const created = await userRepository.upsertOnExternalIdConflict(input);
      trackForCleanup(created.user.id);

      const sameAddress = await userRepository.upsertOnExternalIdConflict(input);
      const newAddress = await userRepository.upsertOnExternalIdConflict({ ...input, email: faker.internet.email() });

      expect([created.emailChanged, sameAddress.emailChanged, newAddress.emailChanged]).toEqual([false, false, true]);
      expect(Object.keys(newAddress.user)).toEqual(Object.keys(created.user));
    });

    it("reports the address of a terminated account as unchanged, since it is kept", async () => {
      const { userRepository, trackForCleanup } = setup();
      const input = newUserInput();
      const { user } = await userRepository.upsertOnExternalIdConflict(input);
      trackForCleanup(user.id);
      await userRepository.updateById(user.id, { accountStatus: "terminated" });

      const { emailChanged } = await userRepository.upsertOnExternalIdConflict({ ...input, email: faker.internet.email() });

      expect(emailChanged).toBe(false);
    });

    it("refreshes the address and its verification of an account that is not terminated", async () => {
      const { userRepository, trackForCleanup } = setup();
      const input = { ...newUserInput(), emailVerified: false };
      const { user } = await userRepository.upsertOnExternalIdConflict(input);
      trackForCleanup(user.id);
      await userRepository.updateById(user.id, { accountStatus: "suspended" });
      const email = faker.internet.email();

      const { user: updated } = await userRepository.upsertOnExternalIdConflict({ ...input, email, emailVerified: true });

      expect(updated).toMatchObject({ email, emailVerified: true });
    });

    it("keeps the address and its verification of a terminated account while refreshing the rest", async () => {
      const { userRepository, trackForCleanup } = setup();
      const input = { ...newUserInput(), emailVerified: true, lastIp: faker.internet.ipv4() };
      const { user } = await userRepository.upsertOnExternalIdConflict(input);
      trackForCleanup(user.id);
      await userRepository.updateById(user.id, { accountStatus: "terminated" });
      const lastIp = faker.internet.ipv4();

      const { user: updated } = await userRepository.upsertOnExternalIdConflict({ ...input, email: faker.internet.email(), emailVerified: false, lastIp });

      expect(updated).toMatchObject({ email: input.email, emailVerified: true, lastIp });
      expect(await userRepository.findById(user.id)).toMatchObject({ email: input.email, emailVerified: true });
    });

    it("refuses a user the attached ability may not write, and writes nothing", async () => {
      const { userRepository } = setup();
      const input = newUserInput();
      const ability = createMongoAbility([{ action: "create", subject: "User", conditions: { userId: faker.string.uuid() } }]);

      await expect(userRepository.accessibleBy(ability, "create").upsertOnExternalIdConflict(input)).rejects.toThrow(ForbiddenError);
      expect(await userRepository.findByUserId(input.userId)).toBeUndefined();
    });
  });

  describe("create", () => {
    it("refuses a user the attached ability may not create, and writes nothing", async () => {
      const { userRepository } = setup();
      const userId = faker.string.uuid();
      const ability = createMongoAbility([{ action: "create", subject: "User", conditions: { userId: faker.string.uuid() } }]);

      await expect(userRepository.accessibleBy(ability, "create").create({ userId })).rejects.toThrow(ForbiddenError);
      expect(await userRepository.findByUserId(userId)).toBeUndefined();
    });
  });

  describe("markOnboarded", () => {
    it("marks a user onboarded once, keeping the first time", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();

      await userRepository.markOnboarded(user.id);
      const firstOnboardedAt = (await userRepository.findById(user.id))?.onboardingSkippedAt;
      await userRepository.markOnboarded(user.id);
      const secondOnboardedAt = (await userRepository.findById(user.id))?.onboardingSkippedAt;

      expect(firstOnboardedAt).toBeInstanceOf(Date);
      expect(secondOnboardedAt).toEqual(firstOnboardedAt);
    });

    it("leaves every other user as they were", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      const otherUser = await createTestUser();

      await userRepository.markOnboarded(user.id);

      expect((await userRepository.findById(otherUser.id))?.onboardingSkippedAt).toBeNull();
    });
  });

  describe("markTrialUnavailable", () => {
    it("marks a user's trial unavailable once, keeping the first time", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();

      await userRepository.markTrialUnavailable(user.id);
      const firstMarkedAt = (await userRepository.findById(user.id))?.trialUnavailableAt;
      await userRepository.markTrialUnavailable(user.id);
      const secondMarkedAt = (await userRepository.findById(user.id))?.trialUnavailableAt;

      expect(firstMarkedAt).toBeInstanceOf(Date);
      expect(secondMarkedAt).toEqual(firstMarkedAt);
    });

    it("marks a user whose own wallet is not activated yet", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      await seedOwnWalletOf(user.id);

      await userRepository.markTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeInstanceOf(Date);
    });

    it("leaves a user whose own wallet is already activated unmarked", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      const wallet = await seedOwnWalletOf(user.id);
      await container.resolve(UserWalletRepository).claimActivation(wallet.id, { endTrial: false });

      await userRepository.markTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeNull();
    });

    it("marks a user whatever wallet another user has activated, and leaves that user unmarked", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      const otherUser = await createTestUser();
      const otherWallet = await seedOwnWalletOf(otherUser.id);
      await container.resolve(UserWalletRepository).claimActivation(otherWallet.id, { endTrial: false });

      await userRepository.markTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeInstanceOf(Date);
      expect((await userRepository.findById(otherUser.id))?.trialUnavailableAt).toBeNull();
    });
  });

  describe("markTrialUnavailable and clearTrialUnavailable under an ability", () => {
    it("leave a user the attached ability may not update as they were", async () => {
      const { userRepository, createTestUser } = setup();
      const unmarkedUser = await createTestUser();
      const markedUser = await createTestUser();
      await userRepository.markTrialUnavailable(markedUser.id);
      const scopedToSomeoneElse = userRepository.accessibleBy(
        createMongoAbility([{ action: "update", subject: "User", conditions: { id: faker.string.uuid() } }]),
        "update"
      );

      await scopedToSomeoneElse.markTrialUnavailable(unmarkedUser.id);
      await scopedToSomeoneElse.clearTrialUnavailable(markedUser.id);

      expect((await userRepository.findById(unmarkedUser.id))?.trialUnavailableAt).toBeNull();
      expect((await userRepository.findById(markedUser.id))?.trialUnavailableAt).toBeInstanceOf(Date);
    });

    it("write a user the attached ability may update", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      const scopedToUser = userRepository.accessibleBy(createMongoAbility([{ action: "update", subject: "User", conditions: { id: user.id } }]), "update");

      await scopedToUser.markTrialUnavailable(user.id);
      const markedAt = (await userRepository.findById(user.id))?.trialUnavailableAt;
      await scopedToUser.clearTrialUnavailable(user.id);

      expect(markedAt).toBeInstanceOf(Date);
      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeNull();
    });
  });

  describe("clearTrialUnavailable", () => {
    it("clears the mark of that user only", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      const otherUser = await createTestUser();
      await userRepository.markTrialUnavailable(user.id);
      await userRepository.markTrialUnavailable(otherUser.id);

      await userRepository.clearTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeNull();
      expect((await userRepository.findById(otherUser.id))?.trialUnavailableAt).toBeInstanceOf(Date);
    });

    it("lets the trial be marked unavailable again afterwards", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();
      await userRepository.markTrialUnavailable(user.id);
      await userRepository.clearTrialUnavailable(user.id);

      await userRepository.markTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeInstanceOf(Date);
    });

    it("leaves a user that was never marked as they were", async () => {
      const { userRepository, createTestUser } = setup();
      const user = await createTestUser();

      await userRepository.clearTrialUnavailable(user.id);

      expect((await userRepository.findById(user.id))?.trialUnavailableAt).toBeNull();
    });
  });

  describe("findTrialUsersByFingerprint", () => {
    it("matches only users whose trial wallet is activated", async () => {
      const { userRepository, createTestUser } = setup();
      const userWalletRepository = container.resolve(UserWalletRepository);
      const fingerprint = faker.string.alphanumeric(24);

      const activatedTrialUser = await createTestUser({ lastFingerprint: fingerprint });
      const activatedWallet = await seedOwnWalletOf(activatedTrialUser.id);
      await userWalletRepository.claimActivation(activatedWallet.id, { endTrial: false });

      const registeredOnlyUser = await createTestUser({ lastFingerprint: fingerprint });
      await seedOwnWalletOf(registeredOnlyUser.id);

      const currentUser = await createTestUser({ lastFingerprint: fingerprint });

      const matches = await userRepository.findTrialUsersByFingerprint(fingerprint, currentUser.id);

      expect(matches).toEqual([{ id: activatedTrialUser.id }]);
    });

    it("matches users by their own trial wallet only, whatever team organizations they created", async () => {
      const { userRepository, createTestUser } = setup();
      const userWalletRepository = container.resolve(UserWalletRepository);
      const fingerprint = faker.string.alphanumeric(24);
      const createActivatedTeamWallet = async (createdByUserId: string) => {
        const team = await seedOrganization({ createdByUserId, type: "team" });
        const { wallet } = await userWalletRepository.getOrCreateForOrganization({ organizationId: team.id, createdByUserId });
        await userWalletRepository.claimActivation(wallet.id, { endTrial: false });
      };

      const trialUser = await createTestUser({ lastFingerprint: fingerprint });
      const trialWallet = await seedOwnWalletOf(trialUser.id);
      await userWalletRepository.claimActivation(trialWallet.id, { endTrial: false });
      await createActivatedTeamWallet(trialUser.id);
      await createActivatedTeamWallet(trialUser.id);

      const teamOnlyUser = await createTestUser({ lastFingerprint: fingerprint });
      await createActivatedTeamWallet(teamOnlyUser.id);

      const currentUser = await createTestUser({ lastFingerprint: fingerprint });

      const matches = await userRepository.findTrialUsersByFingerprint(fingerprint, currentUser.id);

      expect(matches).toEqual([{ id: trialUser.id }]);
    });
  });

  describe("findGrantedTrialByFingerprint", () => {
    it("matches the device's accounts that got a trial inside the window, latest trial first, however long ago they were last active", async () => {
      const { userRepository, fingerprint, signup, seedAccount } = await setupDevice();
      const idleForWeeks = await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 20) }, { lastActiveAt: subDays(new Date(), 20) });
      const stillActive = await seedAccount({ isTrialing: true, activatedAt: subHours(new Date(), 1) }, { lastActiveAt: new Date() });

      const matches = await userRepository.findGrantedTrialByFingerprint(fingerprint, signup.id, 30);

      expect(matches).toEqual([
        { id: stillActive.id, email: stillActive.email },
        { id: idleForWeeks.id, email: idleForWeeks.email }
      ]);
    });

    it("matches a trial that has since ended by converting or by being wiped for abuse", async () => {
      const { userRepository, userWalletRepository, fingerprint, signup, seedAccount } = await setupDevice();
      const converted = await seedAccount({ isTrialing: false, activatedAt: subDays(new Date(), 6), trialEndedAt: subDays(new Date(), 5) });
      const wiped = await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 4) });
      await userWalletRepository.lockForAbuse(wiped.walletId, "hard_signature");
      const wipedBeforeTrialEndWasRecorded = await seedAccount({
        isTrialing: false,
        activatedAt: subDays(new Date(), 3),
        abuseLockedAt: subDays(new Date(), 2)
      });

      const matches = await userRepository.findGrantedTrialByFingerprint(fingerprint, signup.id, 30);

      expect(matches.map(match => match.id)).toEqual([wipedBeforeTrialEndWasRecorded.id, wiped.id, converted.id]);
    });

    it("matches no account whose wallet never got a trial, whether it was paid for, refused its trial or never activated", async () => {
      const { userRepository, userWalletRepository, fingerprint, signup, seedAccount } = await setupDevice();
      const paid = await seedAccount({ isTrialing: true });
      await userWalletRepository.claimActivation(paid.walletId, { endTrial: true });
      const refused = await seedAccount({ isTrialing: true });
      await userWalletRepository.activateLockedForAbuse(refused.walletId, "deleted_trial_account");
      await seedAccount({ isTrialing: true });

      const matches = await userRepository.findGrantedTrialByFingerprint(fingerprint, signup.id, 30);

      expect(matches).toEqual([]);
    });

    it("matches no trial granted before the window", async () => {
      const { userRepository, fingerprint, signup, seedAccount } = await setupDevice();
      const insideWindow = await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 29) });
      await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 31) });

      const matches = await userRepository.findGrantedTrialByFingerprint(fingerprint, signup.id, 30);

      expect(matches.map(match => match.id)).toEqual([insideWindow.id]);
    });

    it("matches neither a trial on another device nor the asking account's own", async () => {
      const { userRepository, fingerprint, seedAccount } = await setupDevice();
      const asking = await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 1) });
      await seedAccount({ isTrialing: true, activatedAt: subDays(new Date(), 1) }, { lastFingerprint: faker.string.alphanumeric(24) });

      const matches = await userRepository.findGrantedTrialByFingerprint(fingerprint, asking.id, 30);

      expect(matches).toEqual([]);
    });
  });

  let cleanup: () => Promise<void>;
  afterEach(async () => {
    await cleanup?.();
  });

  function hoursAgo(hours: number): Date {
    const date = new Date();
    date.setHours(date.getHours() - hours);
    return date;
  }

  function newUserInput() {
    return {
      userId: faker.string.uuid(),
      username: `testuser_${Date.now()}_${faker.string.alphanumeric(6)}`,
      email: faker.internet.email(),
      emailVerified: false,
      subscribedToNewsletter: false
    };
  }

  describe("hasEstablishedUserWithEmailDomain", () => {
    it("answers true for a domain with an account older than the window", async () => {
      const { userRepository, domain, createUserOnDomain, someoneElse } = setupDomain();
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) });

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, someoneElse)).resolves.toBe(true);
    });

    it("answers false when every account on the domain is newer than the window", async () => {
      const { userRepository, domain, createUserOnDomain, someoneElse } = setupDomain();
      await createUserOnDomain({ createdAt: subDays(new Date(), 5) });

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, someoneElse)).resolves.toBe(false);
    });

    it("ignores the excluded account, so aging one signup cannot vouch for its own domain", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      const attacker = await createUserOnDomain({ createdAt: subDays(new Date(), 45) });

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, attacker.id)).resolves.toBe(false);
    });

    it("still answers true when another account on the domain predates the window", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      const attacker = await createUserOnDomain({ createdAt: subDays(new Date(), 45) });
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) });

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, attacker.id)).resolves.toBe(true);
    });

    it("matches the domain part only, never a domain that merely contains it", async () => {
      const { userRepository, domain, createUserOnDomain, someoneElse } = setupDomain();
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) }, `x${domain}`);
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) }, `${domain}.attacker.net`);

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, someoneElse)).resolves.toBe(false);
    });

    it("counts an account on a subdomain of the domain", async () => {
      const { userRepository, domain, createUserOnDomain, someoneElse } = setupDomain();
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) }, `eu.mail.${domain}`);

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, someoneElse)).resolves.toBe(true);
    });

    it("matches a stored address whatever its case", async () => {
      const { userRepository, domain, createUserOnDomain, someoneElse } = setupDomain();
      await createUserOnDomain({ createdAt: subDays(new Date(), 45) }, domain.toUpperCase());

      await expect(userRepository.hasEstablishedUserWithEmailDomain(domain, 30, someoneElse)).resolves.toBe(true);
    });
  });

  describe("countVerifiedCreatedWithEmailDomainSince", () => {
    it("counts the verified accounts on the domain and its subdomains created within the window", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true });
      await createUserOnDomain({ createdAt: subHours(new Date(), 5), emailVerified: true }, `eu.${domain}`);
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true }, domain.toUpperCase());

      await expect(userRepository.countVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toBe(3);
    });

    it("leaves out accounts created before the window", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true });
      await createUserOnDomain({ createdAt: subHours(new Date(), 30), emailVerified: true });

      await expect(userRepository.countVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toBe(1);
    });

    it("leaves out unverified accounts, which anyone can create on someone else's domain", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true });
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: false });

      await expect(userRepository.countVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toBe(1);
    });

    it("leaves out domains that merely contain it", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true }, `x${domain}`);
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true }, `${domain}.attacker.net`);

      await expect(userRepository.countVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toBe(0);
    });
  });

  describe("findVerifiedCreatedWithEmailDomainSince", () => {
    it("lists the verified accounts on the domain and its subdomains created within the window, newest first", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      const older = await createUserOnDomain({ createdAt: subHours(new Date(), 5), emailVerified: true }, `eu.${domain}`);
      const newer = await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true });
      await createUserOnDomain({ createdAt: subHours(new Date(), 30), emailVerified: true });
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: false });
      await createUserOnDomain({ createdAt: subHours(new Date(), 2), emailVerified: true }, `x${domain}`);

      await expect(userRepository.findVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toEqual([
        { id: newer.id, email: newer.email },
        { id: older.id, email: older.email }
      ]);
    });

    it("lists at most 20 accounts", async () => {
      const { userRepository, domain, createUserOnDomain } = setupDomain();
      await Promise.all(Array.from({ length: 21 }, () => createUserOnDomain({ createdAt: subHours(new Date(), 1), emailVerified: true })));

      await expect(userRepository.findVerifiedCreatedWithEmailDomainSince(domain, 24)).resolves.toHaveLength(20);
    });
  });

  describe("hasVerifiedEmail", () => {
    it("answers true for an address a verified account uses, whatever its case and padding", async () => {
      const { userRepository, domain } = setupDomain();
      await userRepository.create({ userId: faker.string.uuid(), email: `Jane@${domain.toUpperCase()}`, emailVerified: true });

      await expect(userRepository.hasVerifiedEmail(` jane@${domain} `)).resolves.toBe(true);
    });

    it("answers false when only an unverified account uses the address", async () => {
      const { userRepository, domain } = setupDomain();
      await userRepository.create({ userId: faker.string.uuid(), email: `jane@${domain}`, emailVerified: false });

      await expect(userRepository.hasVerifiedEmail(`jane@${domain}`)).resolves.toBe(false);
    });
  });

  describe("findIdsWithVerifiedEmail", () => {
    it("finds the account that verified an address, whatever its case and padding", async () => {
      const { userRepository, domain } = setupDomain();
      const user = await userRepository.create({ userId: faker.string.uuid(), email: `Jane@${domain.toUpperCase()}`, emailVerified: true });

      await expect(userRepository.findIdsWithVerifiedEmail(` jane@${domain} `)).resolves.toEqual([{ id: user.id }]);
    });

    it("leaves out an account that never verified the address", async () => {
      const { userRepository, domain } = setupDomain();
      await userRepository.create({ userId: faker.string.uuid(), email: `jane@${domain}`, emailVerified: false });

      await expect(userRepository.findIdsWithVerifiedEmail(`jane@${domain}`)).resolves.toEqual([]);
    });
  });

  async function setupDevice() {
    const userRepository = container.resolve(UserRepository);
    const fingerprint = faker.string.alphanumeric(24);

    return {
      userRepository,
      userWalletRepository: container.resolve(UserWalletRepository),
      fingerprint,
      signup: await userRepository.create({ ...newUserInput(), lastFingerprint: fingerprint }),
      seedAccount: async (wallet: Parameters<typeof seedUserWithWallet>[0], user: { lastActiveAt?: Date; lastFingerprint?: string } = {}) => {
        const seeded = await seedUserWithWallet({ activatedAt: null, ...wallet, user: { ...newUserInput(), lastFingerprint: fingerprint, ...user } });

        return { id: seeded.user.id, email: seeded.user.email, walletId: seeded.wallet.id };
      }
    };
  }

  function setupDomain() {
    const userRepository = container.resolve(UserRepository);
    const domain = `${faker.string.alphanumeric(16).toLowerCase()}.com`;

    async function createUserOnDomain(overrides: { createdAt: Date; emailVerified?: boolean }, onDomain = domain) {
      return await userRepository.create({
        userId: faker.string.uuid(),
        email: `${faker.string.alphanumeric(10)}@${onDomain}`,
        ...overrides
      });
    }

    return { userRepository, domain, createUserOnDomain, someoneElse: faker.string.uuid() };
  }

  function setup() {
    const userRepository = container.resolve(UserRepository);
    const createdUserIds: string[] = [];

    cleanup = async () => {
      if (createdUserIds.length > 0) {
        await userRepository.deleteById(createdUserIds);
      }
    };

    async function createTestUser(overrides: { lastActiveAt?: Date | null; lastIp?: string; lastFingerprint?: string } = {}) {
      const user = await userRepository.create({
        id: faker.string.uuid(),
        ...newUserInput(),
        emailVerified: faker.datatype.boolean(),
        ...overrides
      });
      createdUserIds.push(user.id);
      return user;
    }

    return {
      userRepository,
      createTestUser,
      trackForCleanup: (id: string) => {
        createdUserIds.push(id);
      }
    };
  }
});
