import "@src/app/providers/jobs.provider";

import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { eq } from "drizzle-orm";
import { container } from "tsyringe";

import { TrialStartedHandler } from "@src/app/services/trial-started/trial-started.handler";
import { ActivateTrial } from "@src/billing/events/activate-trial";
import { TrialStarted } from "@src/billing/events/trial-started";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { StripeService } from "@src/billing/services/stripe/stripe.service";
import type { ApiPgDatabase } from "@src/core";
import { JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { DOMAIN_EVENT_NAME } from "@src/core/services/domain-events/domain-events.service";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import { UserRepository } from "@src/user/repositories";
import { TrialSignupHoldService } from "@src/workload-abuse/services/trial-signup-hold/trial-signup-hold.service";
import { ActivateTrialHandler } from "./activate-trial.handler";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganization, seedOrganizationMember } from "@test/seeders/db/organization.seeder";
import { seedPersonalOrganizationOf, seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const DEPLOYMENT_LIMIT = 7_000_000;
const FEE_LIMIT = 3_000_000;

/** The allowance columns are numeric(20, 2), so what the chain granted comes back scaled. */
const STORED_DEPLOYMENT_LIMIT = "7000000.00";
const STORED_FEE_LIMIT = "3000000.00";

const jobWorkers = useJobWorkers(() => [container.resolve(ActivateTrialHandler), container.resolve(TrialStartedHandler)]);

describe(ActivateTrialHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("activates the wallet with the trial limits the chain granted", async () => {
    const { activateTrial, findWallet } = await setup();

    await activateTrial();

    expect(await findWallet()).toMatchObject({
      activatedAt: expect.any(Date),
      deploymentAllowance: STORED_DEPLOYMENT_LIMIT,
      feeAllowance: STORED_FEE_LIMIT
    });
  });

  it("announces the started trial so its email sequence gets scheduled", async () => {
    const { userId, activateTrial, findTrialStartedEvents } = await setup();

    await activateTrial();

    expect(await findTrialStartedEvents()).toHaveLength(1);
    expect((await findTrialStartedEvents())[0].data).toMatchObject({ userId });
  });

  it("announces nothing the second time for a wallet already activated", async () => {
    const { activateTrial, findTrialStartedEvents } = await setup();

    await activateTrial();
    await activateTrial({ again: true });

    expect(await findTrialStartedEvents()).toHaveLength(1);
  });

  it("activates the user's own wallet and never the team organization they created before the job ran", async () => {
    const { activateTrial, findWallet, seedCreatedTeamWallet } = await setup();
    const teamWallet = await seedCreatedTeamWallet();

    await activateTrial();

    expect(await findWallet()).toMatchObject({ isTrialing: true, activatedAt: expect.any(Date), deploymentAllowance: STORED_DEPLOYMENT_LIMIT });
    expect(await findWallet(teamWallet.id)).toMatchObject({ isTrialing: false, activatedAt: null, deploymentAllowance: "0.00", feeAllowance: "0.00" });
  });

  it("activates nothing for a user whose email is not verified", async () => {
    const { dispatchActivateTrial, awaitActivationRetrying, findWallet, findTrialStartedEvents } = await setup({ emailVerified: false });

    await dispatchActivateTrial();
    await awaitActivationRetrying();

    expect(await findWallet()).toBeUndefined();
    expect(await findTrialStartedEvents()).toHaveLength(0);
  });

  it("remembers that the trial is unavailable for a held user, whose wallet stays unactivated", async () => {
    const { dispatchActivateTrial, awaitActivationRetrying, findWallet, findTrialUnavailableAt } = await setup({ isHeld: true });

    await dispatchActivateTrial();
    await awaitActivationRetrying();

    expect(await findTrialUnavailableAt()).toBeInstanceOf(Date);
    expect(await findWallet()).toMatchObject({ activatedAt: null });
  });

  it("forgets an earlier refusal once the trial is granted", async () => {
    const { activateTrial, findWallet, findTrialUnavailableAt } = await setup({ trialUnavailableAt: new Date() });

    await activateTrial();

    expect(await findWallet()).toMatchObject({ activatedAt: expect.any(Date) });
    expect(await findTrialUnavailableAt()).toBeNull();
  });

  it("forgets a refusal that was written after the wallet was activated, the next time it runs", async () => {
    const { userId, activateTrial, findTrialUnavailableAt } = await setup();
    await activateTrial();
    await container.resolve(UserRepository).updateById(userId, { trialUnavailableAt: new Date() });

    await activateTrial({ again: true });

    expect(await findTrialUnavailableAt()).toBeNull();
  });

  it("keeps the wallet activated and grants once when the earlier refusal cannot be forgotten, then forgets it the next time it runs", async () => {
    const { activateTrial, findWallet, findTrialUnavailableAt, authorizeTrialSpending } = await setup({ trialUnavailableAt: new Date() });
    vi.spyOn(container.resolve(UserRepository), "clearTrialUnavailable").mockRejectedValueOnce(new Error("canceling statement due to lock timeout"));

    await activateTrial();

    expect(await findWallet()).toMatchObject({ activatedAt: expect.any(Date), deploymentAllowance: STORED_DEPLOYMENT_LIMIT });
    expect(await findTrialUnavailableAt()).toBeInstanceOf(Date);

    await activateTrial({ again: true });

    expect(authorizeTrialSpending).toHaveBeenCalledTimes(1);
    expect(await findTrialUnavailableAt()).toBeNull();
  });

  it("forgets a refusal left on an activated user who shares a fingerprint with another trial account", async () => {
    const { userId, activateTrial, findTrialUnavailableAt, refuseSharedFingerprints } = await setup({ lastFingerprint: faker.string.alphanumeric(32) });
    await activateTrial();
    await container.resolve(UserRepository).updateById(userId, { trialUnavailableAt: new Date() });
    await refuseSharedFingerprints();

    await activateTrial({ again: true });

    expect(await findTrialUnavailableAt()).toBeNull();
  });

  it("leaves the trial of a user it activates unmarked", async () => {
    const { activateTrial, findTrialUnavailableAt } = await setup();

    await activateTrial();

    expect(await findTrialUnavailableAt()).toBeNull();
  });

  async function setup(input: { emailVerified?: boolean; isHeld?: boolean; trialUnavailableAt?: Date; lastFingerprint?: string } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const userWalletsTable = resolveTable("UserWallets");

    const user = await seedUser({
      email: "trial@example.com",
      emailVerified: input.emailVerified ?? true,
      trialUnavailableAt: input.trialUnavailableAt,
      lastFingerprint: input.lastFingerprint
    });
    await seedPersonalOrganizationOf(user);
    const address = createAkashAddress();

    const walletManager = container.resolve(ManagedUserWalletService);
    vi.spyOn(walletManager, "createWallet").mockResolvedValue({ address });
    const authorizeTrialSpending = vi.spyOn(walletManager, "createAndAuthorizeTrialSpending").mockResolvedValue({
      address,
      limits: { deployment: DEPLOYMENT_LIMIT, fees: FEE_LIMIT }
    });
    vi.spyOn(container.resolve(TrialStartedHandler), "handle").mockResolvedValue();
    vi.spyOn(container.resolve(TrialSignupHoldService), "isHeld").mockResolvedValue(input.isHeld ?? false);

    const activationKey = `activateTrial.${user.id}`;

    return {
      userId: user.id,
      authorizeTrialSpending,
      refuseSharedFingerprints: async () => {
        await seedUserWithWallet({ isTrialing: true, activatedAt: new Date(), user: { lastFingerprint: input.lastFingerprint } });
        vi.spyOn(container.resolve(StripeService), "isProduction", "get").mockReturnValue(true);
        vi.spyOn(container.resolve(FeatureFlagsService), "isEnabledForSubject").mockReturnValue(true);
      },
      findTrialUnavailableAt: async () => (await container.resolve(UserRepository).findById(user.id))?.trialUnavailableAt,
      findWallet: async (walletId?: number) => {
        const [row] = await db
          .select()
          .from(userWalletsTable)
          .where(walletId === undefined ? eq(userWalletsTable.userId, user.id) : eq(userWalletsTable.id, walletId));

        return row;
      },
      seedCreatedTeamWallet: async () => {
        await container.resolve(PersonalOrganizationService).ensureForUser(user);
        const team = await seedOrganization({ createdByUserId: user.id, type: "team" });
        await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: "owner" });
        const [teamWallet] = await db
          .insert(userWalletsTable)
          .values({ userId: null, organizationId: team.id, createdByUserId: user.id, address: createAkashAddress(), isTrialing: false })
          .returning();

        return teamWallet;
      },
      findTrialStartedEvents: () => findJobRows<{ userId: string }>(TrialStarted[DOMAIN_EVENT_NAME], { data: { userId: user.id } }),
      dispatchActivateTrial: async () => {
        await enqueue(new ActivateTrial({ userId: user.id }), { singletonKey: activationKey });
        await startWorkers();
      },
      awaitActivationRetrying: () =>
        vi.waitFor(
          async () => {
            const [row] = await findJobRows(ActivateTrial[JOB_NAME], { singletonKey: activationKey });
            expect(row?.state).toBe("retry");
          },
          { timeout: 20_000, interval: 250 }
        ),
      activateTrial: async (options: { again?: boolean } = {}) => {
        const key = options.again ? `${activationKey}.again` : activationKey;
        await enqueue(new ActivateTrial({ userId: user.id }), { singletonKey: key });
        await startWorkers();
        await expectJobCompleted(ActivateTrial[JOB_NAME], { singletonKey: key });
      }
    };
  }
});
