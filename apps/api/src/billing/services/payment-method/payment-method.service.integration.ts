import { mock } from "@akashnetwork/dev-config/test/mock";
import type { LoggerService } from "@akashnetwork/logging";
import { createMongoAbility } from "@casl/ability";
import { faker } from "@faker-js/faker";
import { describe, expect, it, vi } from "bun:test";
import Stripe from "stripe";

import type { PaymentMethodRepository } from "@src/billing/repositories";
import type { AutoReloadPauseService } from "@src/billing/services/auto-reload-pause/auto-reload-pause.service";
import type { PayerService } from "@src/billing/services/payer/payer.service";
import { paymentMethodHolderOf, PaymentMethodService } from "./payment-method.service";

import { generateDatabasePaymentMethod } from "@test/seeders/database-payment-method.seeder";
import { createTeamPayer, createUserPayer } from "@test/seeders/payer.seeder";
import { generatePaymentMethod } from "@test/seeders/payment-method.seeder";
import { createTestUser } from "@test/seeders/user-test.seeder";

/**
 * These cover the `@WithTransaction` methods, which open a real DB transaction and so can't run as
 * unit specs — they live here (DB-backed `integration` project). The repository is still mocked;
 * only the transaction wrapper needs the database.
 */
const ability = createMongoAbility([{ action: "manage", subject: "all" }]);
const asPaymentMethodResponse = (paymentMethod: Stripe.PaymentMethod) => paymentMethod as unknown as Stripe.Response<Stripe.PaymentMethod>;

describe(PaymentMethodService.name, () => {
  describe("getPaymentMethods", () => {
    const payingUser = () => createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
    const listResponse = (data: Stripe.PaymentMethod[]) => ({ data, has_more: false }) as unknown as Stripe.Response<Stripe.ApiList<Stripe.PaymentMethod>>;

    it("repairs an unsynced remote method by syncing it as the local default", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const remote = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      const healed = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1", fingerprint: "fp_1" }), isDefault: true };
      vi.spyOn(stripe.paymentMethods, "list").mockResolvedValue(listResponse([remote]));
      paymentMethodRepository.findByOwner.mockResolvedValueOnce([]).mockResolvedValueOnce([healed]);
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: healed, isNew: true });

      const result = await service.getPaymentMethods(payingUser(), ability);

      expect(paymentMethodRepository.upsert).toHaveBeenCalledWith({
        userId: "user_1",
        organizationId: "org_1",
        owner: { userId: "user_1" },
        fingerprint: "fp_1",
        paymentMethodId: "pm_1"
      });
      expect(result).toEqual([{ ...remote, validated: false, isDefault: true }]);
    });

    it("repairs multiple unsynced remote methods oldest first", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const older = generatePaymentMethod({ id: "pm_old", created: 100, card: { fingerprint: "fp_old" } });
      const newer = generatePaymentMethod({ id: "pm_new", created: 200, card: { fingerprint: "fp_new" } });
      vi.spyOn(stripe.paymentMethods, "list").mockResolvedValue(listResponse([newer, older]));
      paymentMethodRepository.findByOwner.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: generateDatabasePaymentMethod({ paymentMethodId: "pm_old" }), isNew: true });

      await service.getPaymentMethods(payingUser(), ability);

      expect(paymentMethodRepository.upsert).toHaveBeenNthCalledWith(1, {
        userId: "user_1",
        organizationId: "org_1",
        owner: { userId: "user_1" },
        fingerprint: "fp_old",
        paymentMethodId: "pm_old"
      });
      expect(paymentMethodRepository.upsert).toHaveBeenNthCalledWith(2, {
        userId: "user_1",
        organizationId: "org_1",
        owner: { userId: "user_1" },
        fingerprint: "fp_new",
        paymentMethodId: "pm_new"
      });
    });

    it("returns the merged list when a repair fails", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const remote = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      vi.spyOn(stripe.paymentMethods, "list").mockResolvedValue(listResponse([remote]));
      paymentMethodRepository.findByOwner.mockResolvedValue([]);
      paymentMethodRepository.upsert.mockRejectedValue(new Error("db unavailable"));

      const result = await service.getPaymentMethods(payingUser(), ability);

      expect(result).toEqual([{ ...remote, validated: false, isDefault: false }]);
    });
  });

  describe("markPaymentMethodAsDefault", () => {
    it("sets an already-synced method as the local default without touching the Stripe customer", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const local = generateDatabasePaymentMethod({ paymentMethodId: "pm_1" });
      const remote = generatePaymentMethod({ id: "pm_1", customer: "cus_1" });
      paymentMethodRepository.markAsDefault.mockResolvedValue(local);
      vi.spyOn(stripe.paymentMethods, "retrieve").mockResolvedValue(asPaymentMethodResponse(remote));
      const update = vi.spyOn(stripe.customers, "update");

      const result = await service.markPaymentMethodAsDefault("pm_1", user, ability);

      expect(paymentMethodRepository.markAsDefault).toHaveBeenCalledWith("pm_1", { userId: "user_1" });
      expect(update).not.toHaveBeenCalled();
      expect(paymentMethodRepository.createAsDefault).not.toHaveBeenCalled();
      expect(result).toEqual({ ...remote, validated: local.isValidated, isDefault: local.isDefault });
    });

    it("creates a local record for an unsynced method, then sets it as default", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const remote = generatePaymentMethod({ id: "pm_1", customer: "cus_1", card: { fingerprint: "fp_1" } });
      const created = generateDatabasePaymentMethod({ paymentMethodId: "pm_1", fingerprint: "fp_1" });
      paymentMethodRepository.markAsDefault.mockResolvedValue(undefined);
      paymentMethodRepository.createAsDefault.mockResolvedValue(created);
      vi.spyOn(stripe.paymentMethods, "retrieve").mockResolvedValue(asPaymentMethodResponse(remote));

      const result = await service.markPaymentMethodAsDefault("pm_1", user, ability);

      expect(paymentMethodRepository.createAsDefault).toHaveBeenCalledWith({
        owner: { userId: "user_1" },
        userId: "user_1",
        organizationId: "org_1",
        fingerprint: "fp_1",
        paymentMethodId: "pm_1"
      });
      expect(result).toEqual({ ...remote, validated: created.isValidated, isDefault: created.isDefault });
    });

    it("rejects with 404 without touching local rows when the method belongs to another customer", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      vi.spyOn(stripe.paymentMethods, "retrieve").mockResolvedValue(asPaymentMethodResponse(generatePaymentMethod({ id: "pm_1", customer: "cus_other" })));

      await expect(service.markPaymentMethodAsDefault("pm_1", user, ability)).rejects.toMatchObject({ status: 404 });
      expect(paymentMethodRepository.markAsDefault).not.toHaveBeenCalled();
      expect(paymentMethodRepository.createAsDefault).not.toHaveBeenCalled();
    });

    it("rejects with 404 when Stripe reports the method missing", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      vi.spyOn(stripe.paymentMethods, "retrieve").mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          type: "invalid_request_error",
          code: "resource_missing",
          message: "No such PaymentMethod"
        } as Stripe.StripeRawError)
      );

      await expect(service.markPaymentMethodAsDefault("pm_1", user, ability)).rejects.toMatchObject({ status: 404 });
      expect(paymentMethodRepository.markAsDefault).not.toHaveBeenCalled();
    });

    it("rejects with 403 when an unsynced method has no identifiable fingerprint", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      paymentMethodRepository.markAsDefault.mockResolvedValue(undefined);
      const remote = generatePaymentMethod({ type: "us_bank_account", customer: "cus_1", card: null } as unknown as Parameters<
        typeof generatePaymentMethod
      >[0]);
      vi.spyOn(stripe.paymentMethods, "retrieve").mockResolvedValue(asPaymentMethodResponse(remote));

      await expect(service.markPaymentMethodAsDefault("pm_1", user, ability)).rejects.toMatchObject({ status: 403 });
      expect(paymentMethodRepository.createAsDefault).not.toHaveBeenCalled();
    });
  });

  describe("syncAttached", () => {
    it("upserts a first card as the local default without touching the Stripe customer", async () => {
      const { service, stripe, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: true };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: true });
      const update = vi.spyOn(stripe.customers, "update");

      const result = await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(paymentMethodRepository.upsert).toHaveBeenCalledWith({
        userId: "user_1",
        organizationId: "org_1",
        owner: { userId: "user_1" },
        fingerprint: "fp_1",
        paymentMethodId: "pm_1"
      });
      expect(update).not.toHaveBeenCalled();
      expect(result).toEqual({ isNew: true, isDefault: true });
    });

    it("resumes auto top-up so a wallet paused by declines can charge the new default card", async () => {
      const { service, paymentMethodRepository, autoReloadPauseService } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: true };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: true });

      await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(autoReloadPauseService.resume).toHaveBeenCalledWith({ userId: "user_1" });
    });

    it("keeps the upserted method when resuming auto top-up fails", async () => {
      const { service, paymentMethodRepository, autoReloadPauseService } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: true };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: true });
      autoReloadPauseService.resume.mockRejectedValue(new Error("queue unavailable"));

      const result = await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(result).toEqual({ isNew: true, isDefault: true });
    });

    it("leaves auto top-up alone for a method that does not become the default", async () => {
      const { service, paymentMethodRepository, autoReloadPauseService } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ id: "pm_2", card: { fingerprint: "fp_2" } });
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_2" }), isDefault: false };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: true });

      await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(autoReloadPauseService.resume).not.toHaveBeenCalled();
    });

    it("leaves auto top-up alone for an already-synced method", async () => {
      const { service, paymentMethodRepository, autoReloadPauseService } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: true };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: false });

      const result = await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(autoReloadPauseService.resume).not.toHaveBeenCalled();
      expect(result).toEqual({ isNew: false, isDefault: true });
    });

    it("skips the upsert when the payment method has no fingerprint", async () => {
      const { service, paymentMethodRepository } = setup();
      const user = createUserPayer({ user: { id: "user_1", stripeCustomerId: "cus_1" }, organizationId: "org_1" });
      const paymentMethod = generatePaymentMethod({ type: "us_bank_account", card: null } as unknown as Parameters<typeof generatePaymentMethod>[0]);

      const result = await service.syncAttached({ holder: paymentMethodHolderOf(user), paymentMethod });

      expect(paymentMethodRepository.upsert).not.toHaveBeenCalled();
      expect(result).toBeUndefined();
    });
  });

  describe("removeDetached", () => {
    it("deletes the local record by fingerprint", async () => {
      const { service, paymentMethodRepository } = setup();
      const paymentMethod = generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } });
      paymentMethodRepository.deleteByFingerprint.mockResolvedValue(true);

      const result = await service.removeDetached({ owner: { userId: "user_1" }, paymentMethod });

      expect(paymentMethodRepository.deleteByFingerprint).toHaveBeenCalledWith("fp_1", "pm_1", { userId: "user_1" });
      expect(result).toBe(true);
    });

    it("skips the delete when the payment method has no fingerprint", async () => {
      const { service, paymentMethodRepository } = setup();
      const paymentMethod = generatePaymentMethod({ type: "us_bank_account", card: null } as unknown as Parameters<typeof generatePaymentMethod>[0]);

      const result = await service.removeDetached({ owner: { userId: "user_1" }, paymentMethod });

      expect(paymentMethodRepository.deleteByFingerprint).not.toHaveBeenCalled();
      expect(result).toBe(false);
    });
  });

  describe("syncAttachedFromEvent", () => {
    it("resolves the paying user and upserts the attached payment method", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      const mockUser = createTestUser({ stripeCustomerId: "cus_123" });
      payerService.findByStripeCustomerId.mockResolvedValue({ user: mockUser, personalOrganizationId: "org_1" });
      paymentMethodRepository.upsert.mockResolvedValue({
        paymentMethod: { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: false },
        isNew: true
      });

      await service.syncAttachedFromEvent(createPaymentMethodAttachedEvent({ id: "pm_1", customer: "cus_123", fingerprint: "fp_1" }));

      expect(payerService.findByStripeCustomerId).toHaveBeenCalledWith("cus_123");
      expect(paymentMethodRepository.upsert).toHaveBeenCalledWith({
        userId: mockUser.id,
        organizationId: "org_1",
        owner: { userId: mockUser.id },
        fingerprint: "fp_1",
        paymentMethodId: "pm_1"
      });
    });

    it("returns early without resolving the user when the customer id is missing", async () => {
      const { service, paymentMethodRepository, payerService } = setup();

      await service.syncAttachedFromEvent(createPaymentMethodAttachedEvent({ id: "pm_1", customer: null, fingerprint: "fp_1" }));

      expect(payerService.findByStripeCustomerId).not.toHaveBeenCalled();
      expect(paymentMethodRepository.upsert).not.toHaveBeenCalled();
    });

    it("returns early without upserting when the user is not found", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      payerService.findByStripeCustomerId.mockResolvedValue(undefined);

      await service.syncAttachedFromEvent(createPaymentMethodAttachedEvent({ id: "pm_1", customer: "cus_unknown", fingerprint: "fp_1" }));

      expect(payerService.findByStripeCustomerId).toHaveBeenCalledWith("cus_unknown");
      expect(paymentMethodRepository.upsert).not.toHaveBeenCalled();
    });
  });

  describe("when a team organization's customer is the one Stripe reports", () => {
    it("leaves an attached payment method to be recorded by the member who reads the team's payment methods", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      payerService.findByStripeCustomerId.mockResolvedValue({ team: createTeamPayer().team! });

      await service.syncAttachedFromEvent(createPaymentMethodAttachedEvent({ id: "pm_1", customer: "cus_team", fingerprint: "fp_1" }));

      expect(paymentMethodRepository.upsert).not.toHaveBeenCalled();
    });

    it("removes a detached payment method from the team's", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      const { team } = createTeamPayer();
      payerService.findByStripeCustomerId.mockResolvedValue({ team: team! });

      await service.removeDetachedFromEvent(createPaymentMethodDetachedEvent({ id: "pm_1", customer: "cus_team", fingerprint: "fp_1" }));

      expect(paymentMethodRepository.deleteByFingerprint).toHaveBeenCalledWith("fp_1", "pm_1", { organizationId: team!.id });
    });

    it("records a card synced for the team under the team and resumes the team's auto reload", async () => {
      const { service, paymentMethodRepository, autoReloadPauseService } = setup();
      const payer = createTeamPayer();
      const local = { ...generateDatabasePaymentMethod({ paymentMethodId: "pm_1" }), isDefault: true };
      paymentMethodRepository.upsert.mockResolvedValue({ paymentMethod: local, isNew: true });

      await service.syncAttached({ holder: paymentMethodHolderOf(payer), paymentMethod: generatePaymentMethod({ id: "pm_1", card: { fingerprint: "fp_1" } }) });

      expect(paymentMethodRepository.upsert).toHaveBeenCalledWith({
        userId: payer.user.id,
        organizationId: payer.team!.id,
        owner: { organizationId: payer.team!.id },
        fingerprint: "fp_1",
        paymentMethodId: "pm_1"
      });
      expect(autoReloadPauseService.resume).toHaveBeenCalledWith({ organizationId: payer.team!.id });
    });
  });

  describe("removeDetachedFromEvent", () => {
    it("resolves the user and deletes the local record for a known customer", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      const mockUser = createTestUser({ stripeCustomerId: "cus_123" });
      payerService.findByStripeCustomerId.mockResolvedValue({ user: mockUser, personalOrganizationId: "org_1" });
      paymentMethodRepository.deleteByFingerprint.mockResolvedValue(true);

      await service.removeDetachedFromEvent(createPaymentMethodDetachedEvent({ id: "pm_1", customer: "cus_123", fingerprint: "fp_1" }));

      expect(payerService.findByStripeCustomerId).toHaveBeenCalledWith("cus_123");
      expect(paymentMethodRepository.deleteByFingerprint).toHaveBeenCalledWith("fp_1", "pm_1", { userId: mockUser.id });
    });

    it("returns early without deleting when the user is not found", async () => {
      const { service, paymentMethodRepository, payerService } = setup();
      payerService.findByStripeCustomerId.mockResolvedValue(undefined);

      await service.removeDetachedFromEvent(createPaymentMethodDetachedEvent({ id: "pm_1", customer: "cus_unknown", fingerprint: "fp_1" }));

      expect(paymentMethodRepository.deleteByFingerprint).not.toHaveBeenCalled();
    });
  });

  function setup() {
    const paymentMethodRepository = mock<PaymentMethodRepository>();
    paymentMethodRepository.accessibleBy.mockReturnValue(paymentMethodRepository);
    const payerService = mock<PayerService>();
    const autoReloadPauseService = mock<AutoReloadPauseService>();

    const stripe = new Stripe(`sk_test_${faker.string.alphanumeric(32)}`, { apiVersion: "2025-10-29.clover", httpClient: Stripe.createFetchHttpClient() });

    const service = new PaymentMethodService(stripe, paymentMethodRepository, payerService, autoReloadPauseService, () => mock<LoggerService>());

    return { service, stripe, paymentMethodRepository, payerService, autoReloadPauseService };
  }

  function createPaymentMethodAttachedEvent(params: { id: string; customer: string | null; fingerprint?: string }): Stripe.PaymentMethodAttachedEvent {
    return {
      id: "evt_1",
      type: "payment_method.attached",
      data: {
        object: { id: params.id, customer: params.customer, type: "card", card: { fingerprint: params.fingerprint ?? "fp_abc" } } as Stripe.PaymentMethod
      }
    } as Stripe.PaymentMethodAttachedEvent;
  }

  function createPaymentMethodDetachedEvent(params: { id: string; customer: string | null; fingerprint?: string }): Stripe.PaymentMethodDetachedEvent {
    return {
      id: "evt_1",
      type: "payment_method.detached",
      data: {
        object: { id: params.id, customer: params.customer, type: "card", card: { fingerprint: params.fingerprint ?? "fp_abc" } } as Stripe.PaymentMethod
      }
    } as Stripe.PaymentMethodDetachedEvent;
  }
});
