import { faker } from "@faker-js/faker";
import { addMinutes, subHours } from "date-fns";
import { count, eq, inArray, max, min, type SQL } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReferralService } from "@src/affiliate/services/referral/referral.service";
import { TrialStarted } from "@src/billing/events/trial-started";
import { BalancesService } from "@src/billing/services/balances/balances.service";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { PaymentCreditService } from "@src/billing/services/payment-credit/payment-credit.service";
import { RefillService } from "@src/billing/services/refill/refill.service";
import { TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE, TRIAL_GRANT_IN_FLIGHT_ERROR_CODE } from "@src/billing/services/trial-grant-claim/trial-grant-claim.service";
import { type ApiPgDatabase, POSTGRES_DB, resolveTable } from "@src/core";
import { AnalyticsService } from "@src/core/services/analytics/analytics.service";
import { DomainEventsService } from "@src/core/services/domain-events/domain-events.service";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { TxService } from "@src/core/services/tx/tx.service";
import { PersonalOrganizationService } from "@src/organization/services/personal-organization/personal-organization.service";
import { UserRepository } from "@src/user/repositories";
import { WalletInitializerService } from "./wallet-initializer.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganization, seedOrganizationMember, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedUser, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createOrganizationContext } from "@test/seeders/organization-context.seeder";

const TRIAL_DEPLOYMENT_LIMIT = 7_000_000;
const TRIAL_FEE_LIMIT = 3_000_000;
const STORED_TRIAL_DEPLOYMENT_LIMIT = "7000000.00";
const STORED_TRIAL_FEE_LIMIT = "3000000.00";

describe(WalletInitializerService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("ensureTeamWallet", () => {
    it("provisions a wallet owned by no user, without a trial, with the address its row id derives", async () => {
      const { service, findWallets } = setup();
      const { user, organization } = await seedOrganizationWithOwner();
      const derivedAddress = createAkashAddress();
      const createWallet = vi.spyOn(container.resolve(ManagedUserWalletService), "createWallet").mockResolvedValue({ address: derivedAddress });

      const wallet = await service.ensureTeamWallet(organization, user.id);

      expect(await findWallets(eq(resolveTable("UserWallets").organizationId, organization.id))).toEqual([
        expect.objectContaining({
          id: wallet.id,
          userId: null,
          organizationId: organization.id,
          createdByUserId: user.id,
          isTrialing: false,
          activatedAt: null,
          address: derivedAddress
        })
      ]);
      expect(createWallet).toHaveBeenCalledWith({ addressIndex: wallet.id });
    });

    it("creates one wallet however many times provisioning runs at once", async () => {
      const { service, findWallets } = setup();
      const { user, organization } = await seedOrganizationWithOwner();

      const wallets = await Promise.all([1, 2, 3].map(() => service.ensureTeamWallet(organization, user.id)));

      expect(new Set(wallets.map(wallet => wallet.id)).size).toBe(1);
      expect(await findWallets(eq(resolveTable("UserWallets").organizationId, organization.id))).toHaveLength(1);
    });
  });

  describe("ensureWallet", () => {
    it("files a new user's wallet into their personal organization, even while a team organization is active", async () => {
      const { service, executionContextService, findWallets } = setup();
      const user = await seedUser();
      const personalOrganization = await container.resolve(PersonalOrganizationService).ensureForUser(user);
      const { organization: team } = await seedOrganizationWithOwner();

      const wallet = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: team.id, organizationType: "team" }));
        return await service.ensureWallet(user.id);
      });

      expect(await findWallets(eq(resolveTable("UserWallets").userId, user.id))).toEqual([
        expect.objectContaining({ id: wallet.id, organizationId: personalOrganization.id, createdByUserId: user.id, isTrialing: true })
      ]);
      expect(await findWallets(eq(resolveTable("UserWallets").organizationId, team.id))).toEqual([]);
    });

    it("returns the user's existing wallet while a team organization is active", async () => {
      const { service, executionContextService } = setup();
      const { user, wallet } = await seedUserWithWallet();
      const { organization: team } = await seedOrganizationWithOwner();

      const ensured = await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: team.id, organizationType: "team" }));
        return await service.ensureWallet(user.id);
      });

      expect(ensured).toMatchObject({ id: wallet.id, address: wallet.address });
    });
  });

  describe("initializeAndGrantTrialLimits", () => {
    it("activates the user's own wallet and leaves the team organization they created without a trial, even while that team is active", async () => {
      const { service, executionContextService, findWallets, grantTrial, seedTrialCandidate } = setup();
      const { user, personalOrganization, wallet } = await seedTrialCandidate();
      const team = await seedTeamCreatedBy(user.id);
      const teamWallet = await service.ensureTeamWallet(team, user.id);

      await executionContextService.runWithContext(async () => {
        executionContextService.set("ORGANIZATION_CONTEXT", createOrganizationContext({ organizationId: team.id, organizationType: "team" }));
        return await service.initializeAndGrantTrialLimits(user.id);
      });

      expect(grantTrial).toHaveBeenCalledTimes(1);
      expect(grantTrial).toHaveBeenCalledWith(expect.anything(), { addressIndex: wallet.id });
      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({
          organizationId: personalOrganization.id,
          isTrialing: true,
          activatedAt: expect.any(Date),
          deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT
        })
      ]);
      expect(await findWallets(eq(resolveTable("UserWallets").id, teamWallet.id))).toEqual([
        expect.objectContaining({ isTrialing: false, activatedAt: null, deploymentAllowance: "0.00", feeAllowance: "0.00" })
      ]);
    });

    it("grants one trial and announces it once when two activations of the same user run at once", async () => {
      const { service, findWallets, grantTrial, publish, seedTrialCandidate } = setup({ grantDelayMs: 200 });
      const { user, wallet } = await seedTrialCandidate();

      const activations = await Promise.allSettled([service.initializeAndGrantTrialLimits(user.id), service.initializeAndGrantTrialLimits(user.id)]);

      expect(activations).toContainEqual({ status: "fulfilled", value: expect.objectContaining({ id: wallet.id }) });
      expect(activations).toContainEqual({ status: "rejected", reason: expect.objectContaining({ status: 409, errorCode: TRIAL_GRANT_IN_FLIGHT_ERROR_CODE }) });
      expect(grantTrial).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith(new TrialStarted({ userId: user.id }));
      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: expect.any(Date), deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT, trialGrantClaimedAt: null })
      ]);
    });

    it("holds neither the wallet row nor a transaction while the grants are sent, with the claim already saved", async () => {
      const { service, db, grantTrial, grantedTrialOf, seedTrialCandidate } = setup();
      const wallets = resolveTable("UserWallets");
      const { user, wallet } = await seedTrialCandidate();
      const lockedDuringGrant: unknown[] = [];
      grantTrial.mockImplementationOnce(async (_signer, { addressIndex }) => {
        lockedDuringGrant.push(
          ...(await db.transaction(async tx => await tx.select().from(wallets).where(eq(wallets.id, addressIndex)).for("update", { noWait: true })))
        );
        return grantedTrialOf(addressIndex);
      });

      await service.initializeAndGrantTrialLimits(user.id);

      expect(lockedDuringGrant).toEqual([expect.objectContaining({ id: wallet.id, activatedAt: null, trialGrantClaimedAt: expect.any(Date) })]);
    });

    it("refuses a payment's credit while the grant is in flight and leaves the wallet for the trial to activate", async () => {
      const { service, findWallets, grantTrial, grantedTrialOf, creditPayment, seedTrialCandidate, topUp } = setup();
      const { user, wallet } = await seedTrialCandidate();
      const paymentsDuringGrant: PromiseSettledResult<unknown>[] = [];
      grantTrial.mockImplementationOnce(async (_signer, { addressIndex }) => {
        paymentsDuringGrant.push(...(await Promise.allSettled([topUp(user.id)])));
        return grantedTrialOf(addressIndex);
      });

      await service.initializeAndGrantTrialLimits(user.id);

      expect(paymentsDuringGrant).toEqual([
        { status: "rejected", reason: expect.objectContaining({ status: 409, errorCode: TRIAL_GRANT_IN_FLIGHT_ERROR_CODE }) }
      ]);
      expect(creditPayment).not.toHaveBeenCalled();
      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({ isTrialing: true, activatedAt: expect.any(Date), deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT })
      ]);
    });

    it("credits a payment once the trial is saved", async () => {
      const { service, creditPayment, seedTrialCandidate, topUp } = setup();
      const { user, wallet } = await seedTrialCandidate();
      await service.initializeAndGrantTrialLimits(user.id);

      await topUp(user.id);

      expect(creditPayment).toHaveBeenCalledWith(expect.objectContaining({ wallet: { id: wallet.id, address: wallet.address } }));
    });

    it("activates on the next attempt and announces the trial once when saving fails after the grants landed", async () => {
      const { service, findWallets, grantTrial, publish, seedTrialCandidate } = setup();
      const { user, wallet } = await seedTrialCandidate();
      const referralService = container.resolve(ReferralService);
      vi.spyOn(referralService, "getTrialDeploymentLimit").mockResolvedValue(TRIAL_DEPLOYMENT_LIMIT);
      vi.spyOn(referralService, "recordTrialGranted").mockRejectedValueOnce(new Error("connection terminated"));

      await expect(service.initializeAndGrantTrialLimits(user.id)).rejects.toThrow("connection terminated");

      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: null, deploymentAllowance: "0.00", feeAllowance: "0.00", trialGrantClaimedAt: null })
      ]);
      expect(publish).not.toHaveBeenCalled();

      await service.initializeAndGrantTrialLimits(user.id);

      expect(grantTrial).toHaveBeenCalledTimes(2);
      expect(grantTrial).toHaveBeenNthCalledWith(1, expect.anything(), { addressIndex: wallet.id, deploymentLimit: TRIAL_DEPLOYMENT_LIMIT });
      expect(grantTrial).toHaveBeenNthCalledWith(2, expect.anything(), { addressIndex: wallet.id, deploymentLimit: TRIAL_DEPLOYMENT_LIMIT });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({
          activatedAt: expect.any(Date),
          deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT,
          feeAllowance: STORED_TRIAL_FEE_LIMIT,
          trialGrantClaimedAt: null
        })
      ]);
    });

    it("grants again at once after a grant the signer refused", async () => {
      const { service, findWallets, grantTrial, publish, seedTrialCandidate } = setup();
      const { user, wallet } = await seedTrialCandidate();
      grantTrial.mockRejectedValueOnce(new Error("insufficient fees"));

      await expect(service.initializeAndGrantTrialLimits(user.id)).rejects.toThrow("insufficient fees");

      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: null, trialGrantClaimedAt: null })
      ]);

      await service.initializeAndGrantTrialLimits(user.id);

      expect(grantTrial).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(await findWallets(eq(resolveTable("UserWallets").id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: expect.any(Date), deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT })
      ]);
    });

    it("grants nothing more while a grant the signer could not decide may still land, then grants again once it no longer can", async () => {
      const { service, db, findWallets, grantTrial, publish, seedTrialCandidate } = setup();
      const wallets = resolveTable("UserWallets");
      const { user, wallet } = await seedTrialCandidate();
      grantTrial.mockRejectedValueOnce(new TxOutcomeUnknownError("PENDING_TRIAL_GRANT"));

      await expect(service.initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({ errorCode: "tx_outcome_unknown" });
      await expect(service.initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({ status: 409, errorCode: TRIAL_GRANT_IN_FLIGHT_ERROR_CODE });

      expect(grantTrial).toHaveBeenCalledTimes(1);
      expect(await findWallets(eq(wallets.id, wallet.id))).toEqual([expect.objectContaining({ activatedAt: null, trialGrantClaimedAt: expect.any(Date) })]);

      await db
        .update(wallets)
        .set({ trialGrantClaimedAt: subHours(new Date(), 1) })
        .where(eq(wallets.id, wallet.id));
      await service.initializeAndGrantTrialLimits(user.id);

      expect(grantTrial).toHaveBeenCalledTimes(2);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(await findWallets(eq(wallets.id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: expect.any(Date), deploymentAllowance: STORED_TRIAL_DEPLOYMENT_LIMIT, trialGrantClaimedAt: null })
      ]);
    });

    it("saves nothing and keeps the other activation's claim when its own was taken over while the grants were sent", async () => {
      const { service, db, findWallets, grantTrial, grantedTrialOf, publish, seedTrialCandidate } = setup();
      const wallets = resolveTable("UserWallets");
      const { user, wallet } = await seedTrialCandidate();
      const takenOverAt = addMinutes(new Date(), 1);
      grantTrial.mockImplementationOnce(async (_signer, { addressIndex }) => {
        await db.update(wallets).set({ trialGrantClaimedAt: takenOverAt }).where(eq(wallets.id, addressIndex));
        return grantedTrialOf(addressIndex);
      });

      await expect(service.initializeAndGrantTrialLimits(user.id)).rejects.toMatchObject({ status: 409, errorCode: TRIAL_GRANT_CLAIM_LAPSED_ERROR_CODE });

      expect(publish).not.toHaveBeenCalled();
      expect(await findWallets(eq(wallets.id, wallet.id))).toEqual([
        expect.objectContaining({ activatedAt: null, deploymentAllowance: "0.00", trialGrantClaimedAt: takenOverAt })
      ]);
    });

    it("grants no new trial to a user who used theirs before organizations existed, after they create a team", async () => {
      const { service, findWallets, grantTrial, publish } = setup();
      const usedAt = new Date("2025-01-15T00:00:00.000Z");
      const { user, wallet } = await seedUserWithWallet({
        user: { emailVerified: true },
        isTrialing: false,
        activatedAt: usedAt,
        deploymentAllowance: "12.50",
        feeAllowance: "3.00"
      });
      const personalOrganization = await container.resolve(PersonalOrganizationService).ensureForUser(user);
      await container.resolve(PersonalOrganizationService).adoptUserRows(user, personalOrganization);
      const team = await seedTeamCreatedBy(user.id);
      await service.ensureTeamWallet(team, user.id);

      await service.initializeAndGrantTrialLimits(user.id);

      expect(grantTrial).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(await findWallets(eq(resolveTable("UserWallets").userId, user.id))).toEqual([
        expect.objectContaining({
          id: wallet.id,
          organizationId: personalOrganization.id,
          isTrialing: false,
          activatedAt: usedAt,
          deploymentAllowance: "12.50",
          feeAllowance: "3.00"
        })
      ]);
    });
  });

  it("never renumbers, re-keys or drops an existing wallet while wallets move to organizations", async () => {
    const { service, findWallets, walletIdRange } = setup();
    const accounts = await Promise.all([1, 2, 3].map(() => seedUserWithWallet()));
    const walletIds = accounts.map(({ wallet }) => wallet.id);
    const before = await findWallets(inArray(resolveTable("UserWallets").id, walletIds));
    const rangeBefore = await walletIdRange();

    for (const { user } of accounts) {
      const organization = await container.resolve(PersonalOrganizationService).ensureForUser(user);
      await container.resolve(PersonalOrganizationService).adoptUserRows(user, organization);
      await service.ensureWallet(user.id);
    }
    const { user: teamOwner, organization: team } = await seedOrganizationWithOwner();
    const teamWallet = await service.ensureTeamWallet(team, teamOwner.id);
    await container.resolve(UserRepository).deleteById(accounts[0].user.id);

    const after = await findWallets(inArray(resolveTable("UserWallets").id, walletIds));
    expect(after.map(({ id, address }) => ({ id, address }))).toEqual(before.map(({ id, address }) => ({ id, address })));
    expect(after.find(wallet => wallet.id === accounts[0].wallet.id)).toMatchObject({ userId: null });
    expect(await walletIdRange()).toEqual({ min: rangeBefore.min, max: teamWallet.id, count: rangeBefore.count + 1 });
    expect(teamWallet.id).toBeGreaterThan(rangeBefore.max!);
  });

  async function seedTeamCreatedBy(userId: string) {
    const team = await seedOrganization({ createdByUserId: userId, type: "team" });
    await seedOrganizationMember({ organizationId: team.id, userId, role: "owner" });

    return team;
  }

  function setup(input: { grantDelayMs?: number } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const wallets = resolveTable("UserWallets");
    const service = container.resolve(WalletInitializerService);
    const grantedTrialOf = (addressIndex: number) => ({
      address: `granted-${addressIndex}`,
      limits: { deployment: TRIAL_DEPLOYMENT_LIMIT, fees: TRIAL_FEE_LIMIT }
    });
    const grantTrial = vi
      .spyOn(container.resolve(ManagedUserWalletService), "createAndAuthorizeTrialSpending")
      .mockImplementation(async (_signer, { addressIndex }) => {
        await new Promise(resolve => setTimeout(resolve, input.grantDelayMs ?? 0));
        return grantedTrialOf(addressIndex);
      });
    const publish = vi.spyOn(container.resolve(DomainEventsService), "publish").mockResolvedValue(null);
    const creditPayment = vi.spyOn(container.resolve(PaymentCreditService), "creditOnce").mockResolvedValue();
    vi.spyOn(container.resolve(ManagedUserWalletService), "authorizeSpending").mockResolvedValue();
    vi.spyOn(container.resolve(BalancesService), "refreshUserWalletLimits").mockResolvedValue();
    vi.spyOn(container.resolve(AnalyticsService), "track").mockReturnValue(undefined);

    return {
      service,
      db,
      grantTrial,
      grantedTrialOf,
      publish,
      creditPayment,
      topUp: async (userId: string) =>
        await container
          .resolve(TxService)
          .transaction(() => container.resolve(RefillService).topUpWallet(1000, { userId }, { payment: { transactionId: faker.string.uuid() } })),
      executionContextService: container.resolve(ExecutionContextService),
      findWallets: async (where: SQL | undefined) => await db.select().from(wallets).where(where).orderBy(wallets.id),
      walletIdRange: async () => {
        const [range] = await db.select({ min: min(wallets.id), max: max(wallets.id), count: count() }).from(wallets);
        return range;
      },
      seedTrialCandidate: async () => {
        const user = await seedUser({ email: faker.internet.email().toLowerCase(), emailVerified: true });
        const personalOrganization = await container.resolve(PersonalOrganizationService).ensureForUser(user);
        const wallet = await service.ensureWallet(user.id);

        return { user, personalOrganization, wallet };
      }
    };
  }
});
