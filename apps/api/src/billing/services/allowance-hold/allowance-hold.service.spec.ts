import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AllowanceHoldRepository } from "@src/billing/repositories/allowance-hold/allowance-hold.repository";
import type { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { TxOutcomeUnknownError } from "@src/billing/services/external-signer-http-sdk/tx-outcome.error";
import type { CreateLogger } from "@src/core";
import {
  ALLOWANCE_CHANGE_IN_PROGRESS_ERROR_CODE,
  AllowanceHoldService,
  GRANT_WAIT_SLACK_MS,
  MAX_DEPOSIT_WAIT_MS,
  POLL_INTERVAL_MS
} from "./allowance-hold.service";

import { mockConfigService } from "@test/mocks/config-service.mock";

describe(AllowanceHoldService.name, () => {
  const holdMs = 180_000 + 120_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("whileDepositing", () => {
    it("releases the hold only once the deposit has settled", async () => {
      const { service, repository, walletId } = setup();
      const deposit = vi.fn().mockResolvedValue("tx");

      expect(await service.whileDepositing(walletId, deposit)).toBe("tx");

      expect(repository.acquire).toHaveBeenCalledWith({ walletId, kind: "deposit", ttlMs: holdMs });
      expect(repository.release).toHaveBeenCalledWith("hold-1");
      expect(deposit.mock.invocationCallOrder[0]).toBeGreaterThan(repository.acquire.mock.invocationCallOrder[0]);
      expect(deposit.mock.invocationCallOrder[0]).toBeLessThan(repository.release.mock.invocationCallOrder[0]);
    });

    it("signs the deposit once the grant holding the wallet lets it", async () => {
      const { service, repository, walletId } = setup();
      repository.acquire.mockResolvedValueOnce(undefined).mockResolvedValueOnce("hold-2");
      const deposit = vi.fn().mockResolvedValue("tx");

      const result = service.whileDepositing(walletId, deposit);
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
      expect(deposit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(await result).toBe("tx");
      expect(repository.release).toHaveBeenCalledWith("hold-2");
    });

    it("refuses the deposit unsigned when the grant outlasts the wait", async () => {
      const { service, repository, walletId } = setup();
      repository.acquire.mockResolvedValue(undefined);
      const deposit = vi.fn();
      const settled = vi.fn();

      const result = service.whileDepositing(walletId, deposit).catch(error => {
        settled();
        return error;
      });
      await vi.advanceTimersByTimeAsync(MAX_DEPOSIT_WAIT_MS - POLL_INTERVAL_MS);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

      expect(await result).toMatchObject({
        status: 503,
        errorCode: ALLOWANCE_CHANGE_IN_PROGRESS_ERROR_CODE,
        message: "Your credits are being updated, so this can't go through yet. Try again in a moment."
      });
      expect(deposit).not.toHaveBeenCalled();
      expect(repository.release).not.toHaveBeenCalled();
    });

    it("releases the hold when the deposit is known not to have landed", async () => {
      const { service, repository, walletId } = setup();
      const error = new Error("insufficient funds");

      await expect(service.whileDepositing(walletId, vi.fn().mockRejectedValue(error))).rejects.toBe(error);

      expect(repository.release).toHaveBeenCalledWith("hold-1");
    });

    it("leaves the hold to expire when the deposit may still land", async () => {
      const { service, repository, walletId } = setup();
      const error = new TxOutcomeUnknownError("HASH");

      await expect(service.whileDepositing(walletId, vi.fn().mockRejectedValue(error))).rejects.toBe(error);

      expect(repository.release).not.toHaveBeenCalled();
    });

    it("reports a landed deposit as landed even when its hold cannot be released", async () => {
      const { service, repository, logger, walletId } = setup();
      const error = new Error("connection lost");
      repository.release.mockRejectedValue(error);

      expect(await service.whileDepositing(walletId, vi.fn().mockResolvedValue("tx"))).toBe("tx");

      expect(logger.error).toHaveBeenCalledWith({ event: "ALLOWANCE_HOLD_RELEASE_FAILED", walletId, holdId: "hold-1", error });
    });
  });

  describe("whileGranting", () => {
    it("grants after the running deposits settled, telling when the allowance last changed", async () => {
      const { service, repository, walletId } = setup();
      const settledAt = faker.date.recent();
      repository.hasActiveDeposit.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      repository.findLastSettledAt.mockResolvedValue(settledAt);
      const grant = vi.fn().mockResolvedValue("tx");

      const result = service.whileGranting(walletId, grant);
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
      expect(grant).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(await result).toBe("tx");
      expect(grant).toHaveBeenCalledWith(settledAt);
      expect(repository.acquire).toHaveBeenCalledWith({ walletId, kind: "grant", ttlMs: holdMs + GRANT_WAIT_SLACK_MS });
      expect(repository.hasActiveDeposit).toHaveBeenCalledWith(walletId);
      expect(repository.findLastSettledAt).toHaveBeenCalledWith(walletId, { except: "hold-1" });
      expect(repository.release).toHaveBeenCalledWith("hold-1");
    });

    it("renews the hold after waiting, so it covers the whole grant", async () => {
      const { service, repository, walletId } = setup();
      const grant = vi.fn().mockResolvedValue("tx");

      await service.whileGranting(walletId, grant);

      expect(repository.extend).toHaveBeenCalledWith({ id: "hold-1", walletId, ttlMs: holdMs });
      expect(repository.extend.mock.invocationCallOrder[0]).toBeLessThan(grant.mock.invocationCallOrder[0]);
    });

    it("refuses to grant when its hold expired before it could be renewed", async () => {
      const { service, repository, walletId } = setup();
      repository.extend.mockResolvedValue(false);
      const grant = vi.fn();

      await expect(service.whileGranting(walletId, grant)).rejects.toMatchObject({ status: 503, errorCode: ALLOWANCE_CHANGE_IN_PROGRESS_ERROR_CODE });

      expect(grant).not.toHaveBeenCalled();
    });

    it("outwaits a deposit whose outcome stays unknown until its hold expires", async () => {
      const { service, repository, walletId } = setup();
      repository.hasActiveDeposit.mockResolvedValue(true);
      const grant = vi.fn().mockResolvedValue("tx");

      const result = service.whileGranting(walletId, grant);
      await vi.advanceTimersByTimeAsync(holdMs - POLL_INTERVAL_MS);
      repository.hasActiveDeposit.mockResolvedValue(false);
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

      expect(await result).toBe("tx");
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: AllowanceHoldService.name });
  });

  function setup() {
    vi.useFakeTimers();
    const repository = mock<AllowanceHoldRepository>();
    repository.acquire.mockResolvedValue("hold-1");
    repository.hasActiveDeposit.mockResolvedValue(false);
    repository.extend.mockResolvedValue(true);
    repository.findLastSettledAt.mockResolvedValue(undefined);
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new AllowanceHoldService(repository, mockConfigService<BillingConfigService>({ TX_SIGNER_REQUEST_TIMEOUT_MS: 180_000 }), createLogger);

    return { service, repository, logger, createLogger, walletId: faker.number.int({ min: 1, max: 1_000_000 }) };
  }
});
