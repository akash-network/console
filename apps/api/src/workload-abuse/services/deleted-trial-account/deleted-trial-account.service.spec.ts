import { faker } from "@faker-js/faker";
import { addMilliseconds, subDays, subHours } from "date-fns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CreateLogger } from "@src/core/providers/logging.provider";
import type { JobQueueService } from "@src/core/services/job-queue/job-queue.service";
import type { TxService } from "@src/core/services/tx/tx.service";
import { hashAccount, hashBrowserId, hashFingerprint } from "@src/workload-abuse/lib/account-hashes/account-hashes";
import type {
  DeletedTrialAccountOutput,
  DeletedTrialAccountRepository
} from "@src/workload-abuse/repositories/deleted-trial-account/deleted-trial-account.repository";
import { ReviewRefusedTrial } from "@src/workload-abuse/services/review-refused-trial/review-refused-trial.handler";
import type { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import { DeletedTrialAccountService } from "./deleted-trial-account.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createUserWallet } from "@test/seeders/user-wallet.seeder";

const SECRET = "a".repeat(32);
const NOW = new Date("2026-06-15T12:00:00.000Z");
const MEMORY_DAYS = 9;
const COOLDOWN_HOURS = 4;
const MAX_RETURNS = 3;
const BROWSER_ID = "3f2b1c9a-8d4e-4b7a-9c1d-5e6f7a8b9c0d";

describe(DeletedTrialAccountService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("remember", () => {
    it("records the keyed hashes and the wallet address of the deleted account", async () => {
      const { service, repository } = setup();
      const account = createUser({ userId: "auth0|abc123", email: "  Jane.Doe@Example.COM ", lastFingerprint: "f00d", lastBrowserId: BROWSER_ID });
      const wallet = trialWallet();

      await service.remember(account, wallet);

      expect(repository.create).toHaveBeenCalledWith({ ...hashesOf(account), walletAddress: wallet.address });
      expect(repository.create.mock.calls[0][0]).toEqual({
        identityHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        emailHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        fingerprintHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        browserIdHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        walletAddress: wallet.address
      });
    });

    it("records no browser id hash while browser id matching is off", async () => {
      const { service, repository } = setup({ browserMatchMode: "off" });

      await service.remember(createUser({ lastBrowserId: BROWSER_ID }), trialWallet());

      expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ browserIdHash: null }));
    });

    it("records the browser id hash while browser id matching only reports, so enforcing it later has records to match", async () => {
      const { service, repository } = setup({ browserMatchMode: "report" });

      await service.remember(createUser({ lastBrowserId: BROWSER_ID }), trialWallet());

      expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ browserIdHash: hashBrowserId(SECRET, BROWSER_ID) }));
    });

    it("records nothing for a deleted account on the e2e inbox domain, and says so", async () => {
      const { service, repository, logger } = setup({ e2eEmailDomain: "e2e.akash.test" });
      const account = createUser({ email: " E2E-1a2b3c4d@E2E.Akash.Test ", emailVerified: true });

      await service.remember(account, trialWallet());

      expect(repository.create).not.toHaveBeenCalled();
      expect(repository.deleteOlderThan).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith({ event: "DELETED_TRIAL_ACCOUNT_NOT_REMEMBERED_FOR_E2E", userId: account.id });
    });

    it.each(["jane@akash.test", "jane@sub.e2e.akash.test", "jane@note2e.akash.test", "e2e.akash.test@example.com"])(
      "records the deleted account %s, which is not on the e2e inbox domain",
      async email => {
        const { service, repository, logger } = setup({ e2eEmailDomain: "e2e.akash.test" });

        await service.remember(createUser({ email, emailVerified: true }), trialWallet());

        expect(repository.create).toHaveBeenCalledTimes(1);
        expect(logger.info).not.toHaveBeenCalledWith(expect.objectContaining({ event: "DELETED_TRIAL_ACCOUNT_NOT_REMEMBERED_FOR_E2E" }));
      }
    );

    it("records a deleted account on the e2e inbox domain whose email was never verified", async () => {
      const { service, repository } = setup({ e2eEmailDomain: "e2e.akash.test" });

      await service.remember(createUser({ email: "e2e-1a2b3c4d@e2e.akash.test", emailVerified: false }), trialWallet());

      expect(repository.create).toHaveBeenCalledTimes(1);
    });

    it("records every deleted account while no e2e inbox domain is configured", async () => {
      const { service, repository } = setup();

      await service.remember(createUser({ email: "e2e-1a2b3c4d@e2e.akash.test", emailVerified: true }), trialWallet());
      await service.remember(createUser({ email: "jane@undefined", emailVerified: true }), trialWallet());

      expect(repository.create).toHaveBeenCalledTimes(2);
    });

    it("records a deleted account that has no email even with an e2e inbox domain configured", async () => {
      const { service, repository } = setup({ e2eEmailDomain: "e2e.akash.test" });

      await service.remember(createUser({ userId: "auth0|abc123", email: null, emailVerified: true }), trialWallet());

      expect(repository.create).toHaveBeenCalledTimes(1);
    });

    it("drops the records past the configured age before adding one", async () => {
      const { service, repository } = setup();

      await service.remember(createUser(), trialWallet());

      expect(repository.deleteOlderThan).toHaveBeenCalledWith(subDays(NOW, MEMORY_DAYS));
      expect(repository.deleteOlderThan.mock.invocationCallOrder[0]).toBeLessThan(repository.create.mock.invocationCallOrder[0]);
    });

    it("logs the record under the deleted account's id", async () => {
      const { service, logger } = setup();
      const account = createUser();

      await service.remember(account, trialWallet());

      expect(logger.info).toHaveBeenCalledWith({ event: "DELETED_TRIAL_ACCOUNT_REMEMBERED", userId: account.id });
    });

    it.each([undefined, createUserWallet({ isTrialing: true, activatedAt: null }), createUserWallet({ isTrialing: false, activatedAt: new Date() })])(
      "records nothing for ineligible wallet %#",
      async wallet => {
        const { service, repository, logger } = setup();

        await service.remember(createUser(), wallet);

        expect(repository.deleteOlderThan).not.toHaveBeenCalled();
        expect(repository.create).not.toHaveBeenCalled();
        expect(logger.info).not.toHaveBeenCalled();
      }
    );

    it("records nothing while the record age is 0 days", async () => {
      const { service, repository } = setup({ memoryDays: 0 });

      await service.remember(createUser(), trialWallet());

      expect(repository.deleteOlderThan).not.toHaveBeenCalled();
      expect(repository.create).not.toHaveBeenCalled();
    });

    it("records nothing for an account with neither an identity, an email, a fingerprint nor a browser id", async () => {
      const { service, repository } = setup();

      await service.remember(createUser({ userId: null, email: null, lastFingerprint: null, lastBrowserId: null }), trialWallet());

      expect(repository.deleteOlderThan).not.toHaveBeenCalled();
      expect(repository.create).not.toHaveBeenCalled();
    });

    it.each([
      { userId: "auth0|abc123", email: null, lastFingerprint: null, lastBrowserId: null },
      { userId: null, email: "jane@example.com", lastFingerprint: null, lastBrowserId: null },
      { userId: null, email: null, lastFingerprint: "f00d", lastBrowserId: null },
      { userId: null, email: null, lastFingerprint: null, lastBrowserId: BROWSER_ID }
    ])("records an account that has only one of its identity, email, fingerprint and browser id, case %#", async identity => {
      const { service, repository } = setup();
      const account = createUser(identity);
      const wallet = trialWallet();

      await service.remember(account, wallet);

      expect(repository.create).toHaveBeenCalledWith({ ...hashesOf(account), walletAddress: wallet.address });
    });
  });

  describe("forgetRefusalsOf", () => {
    it("clears the account from the records it was refused over", async () => {
      const { service, repository } = setup();
      const account = createUser();

      await service.forgetRefusalsOf(account);

      expect(repository.clearRefusalsOf).toHaveBeenCalledWith(account.id);
    });
  });

  describe("refusesTrialOf", () => {
    it("looks the account up by its keyed hashes among the records inside the configured age", async () => {
      const { service, repository } = setup({ cooldownHours: 4 });
      const account = createUser({ userId: "auth0|abc123", email: "JANE.doe+trial@example.com", lastFingerprint: "f00d" });

      await service.refusesTrialOf(account);

      expect(repository.findByAnyHashSince).toHaveBeenCalledWith(
        { ...hashAccount(SECRET, account), fingerprintHash: hashFingerprint(SECRET, "f00d"), browserIdHash: null },
        subDays(NOW, MEMORY_DAYS)
      );
    });

    it("looks the account up without its fingerprint while fingerprint matching is switched off", async () => {
      const { service, repository } = setup({ cooldownHours: 4, matchesFingerprint: false });
      const account = createUser({ lastFingerprint: "f00d" });

      await service.refusesTrialOf(account);

      expect(repository.findByAnyHashSince).toHaveBeenCalledWith(
        { ...hashAccount(SECRET, account), fingerprintHash: null, browserIdHash: null },
        subDays(NOW, MEMORY_DAYS)
      );
    });

    it("refuses an account that only its browser id links to the deletions, while browser id matching is enforced", async () => {
      const { service, repository, account } = setupBrowserIdOnlyMatch({ browserMatchMode: "enforce" });

      await expect(service.refusesTrialOf(account)).resolves.toBe(true);

      expect(repository.findByAnyHashSince).toHaveBeenCalledTimes(1);
      expect(repository.markRefusedOnce).toHaveBeenCalledTimes(1);
    });

    it("lets that account through and only logs the refusal while browser id matching reports", async () => {
      const { service, repository, jobQueueService, logger, account } = setupBrowserIdOnlyMatch({ browserMatchMode: "report" });

      await expect(service.refusesTrialOf(account)).resolves.toBe(false);

      expect(logger.info).toHaveBeenCalledWith({ event: "TRIAL_REFUSED_AFTER_ACCOUNT_DELETION_BROWSER_DRY_RUN", userId: account.id, deletionsOnRecord: 1 });
      expect(repository.markRefusedOnce).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("lets that account through without looking its browser id up while browser id matching is off", async () => {
      const { service, repository, logger, account } = setupBrowserIdOnlyMatch({ browserMatchMode: "off" });

      await expect(service.refusesTrialOf(account)).resolves.toBe(false);

      expect(repository.findByAnyHashSince).toHaveBeenCalledTimes(1);
      expect(logger.info).not.toHaveBeenCalled();
    });

    it("logs no browser id dry run when the browser id links the account to nothing that would refuse it", async () => {
      const { service, logger } = setup({ browserMatchMode: "report", deletionAgesInHours: [30] });

      await expect(service.refusesTrialOf(createUser({ lastBrowserId: BROWSER_ID }))).resolves.toBe(false);

      expect(logger.info).not.toHaveBeenCalled();
    });

    it("reads the records once for an account with no browser id while browser id matching reports", async () => {
      const { service, repository } = setup({ browserMatchMode: "report" });

      await service.refusesTrialOf(createUser({ lastBrowserId: null }));

      expect(repository.findByAnyHashSince).toHaveBeenCalledTimes(1);
    });

    it("logs only the refusal, not a dry run, for an account already recognised without its browser id", async () => {
      const { service, logger } = setup({ browserMatchMode: "report", deletionAgesInHours: [1] });
      const account = createUser({ lastBrowserId: BROWSER_ID });

      await service.refusesTrialOf(account);

      expect(logger.info.mock.calls).toEqual([[{ event: "TRIAL_REFUSED_AFTER_ACCOUNT_DELETION", userId: account.id, deletionsOnRecord: 1 }]]);
    });

    it("refuses nothing and reads no record while the record age is 0 days", async () => {
      const { service, repository, txService } = setup({ memoryDays: 0, cooldownHours: 4, maxReturns: 0, deletionAgesInHours: [1] });

      await expect(service.refusesTrialOf(createUser())).resolves.toBe(false);

      expect(repository.findByAnyHashSince).not.toHaveBeenCalled();
      expect(txService.transaction).not.toHaveBeenCalled();
    });

    it.each([
      { cooldownHours: 4, maxReturns: 3, deletionAgesInHours: [], isRefused: false },
      { cooldownHours: 4, maxReturns: 3, deletionAgesInHours: [3], isRefused: true },
      { cooldownHours: 4, maxReturns: 3, deletionAgesInHours: [4], isRefused: false },
      { cooldownHours: 4, maxReturns: 3, deletionAgesInHours: [5, 6, 7], isRefused: false },
      { cooldownHours: 4, maxReturns: 0, deletionAgesInHours: [50], isRefused: true },
      { cooldownHours: 4, maxReturns: 1, deletionAgesInHours: [50], isRefused: false },
      { cooldownHours: 4, maxReturns: 2, deletionAgesInHours: [50, 60], isRefused: false },
      { cooldownHours: 4, maxReturns: 2, deletionAgesInHours: [3, 60], isRefused: true },
      { cooldownHours: 4, maxReturns: 1, deletionAgesInHours: [50, 60], isRefused: true }
    ])("decides case %# from the configured limits and the deletions on record", async ({ isRefused, ...input }) => {
      const { service, txService, jobQueueService } = setup(input);

      await expect(service.refusesTrialOf(createUser())).resolves.toBe(isRefused);

      expect(txService.transaction).toHaveBeenCalledTimes(isRefused ? 1 : 0);
      expect(jobQueueService.enqueue).toHaveBeenCalledTimes(isRefused ? 1 : 0);
    });

    it("refuses a deletion recorded a moment inside the limit", async () => {
      const { service, repository } = setup({ cooldownHours: 4 });
      repository.findByAnyHashSince.mockResolvedValue([deletion({ createdAt: addMilliseconds(subHours(NOW, 4), 1) })]);

      await expect(service.refusesTrialOf(createUser())).resolves.toBe(true);
    });

    it("marks the latest deletion with the refused account and queues its review in one transaction", async () => {
      const { service, repository, txService, jobQueueService, deletions } = setup({ cooldownHours: 4, deletionAgesInHours: [1, 30, 60] });
      const account = createUser();
      let isInsideTransaction = false;
      const writesInsideTransaction: string[] = [];
      txService.transaction.mockImplementation(async callback => {
        isInsideTransaction = true;
        const result = await callback();
        isInsideTransaction = false;
        return result;
      });
      repository.markRefusedOnce.mockImplementation(async () => {
        if (isInsideTransaction) writesInsideTransaction.push("mark");
        return true;
      });
      jobQueueService.enqueue.mockImplementation(async () => {
        if (isInsideTransaction) writesInsideTransaction.push("enqueue");
        return faker.string.uuid();
      });

      await service.refusesTrialOf(account);

      expect(repository.markRefusedOnce).toHaveBeenCalledWith(deletions[0].id, account.id);
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(
        new ReviewRefusedTrial({
          userId: account.id,
          deletedAccount: { walletAddress: deletions[0].walletAddress, deletedAt: deletions[0].createdAt.toISOString(), deletionsOnRecord: 3 }
        })
      );
      expect(writesInsideTransaction).toEqual(["mark", "enqueue"]);
    });

    it("refuses again without a second review once the account was already refused over the deletion", async () => {
      const { service, repository, jobQueueService } = setup({ cooldownHours: 4, deletionAgesInHours: [1] });
      repository.markRefusedOnce.mockResolvedValue(false);

      await expect(service.refusesTrialOf(createUser())).resolves.toBe(true);

      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("logs a refusal under the refused account's id, and nothing when the trial goes ahead", async () => {
      const refused = setup({ cooldownHours: 4, deletionAgesInHours: [1, 30] });
      const allowed = setup({ cooldownHours: 4, deletionAgesInHours: [30] });
      const account = createUser();

      await refused.service.refusesTrialOf(account);
      await allowed.service.refusesTrialOf(account);

      expect(refused.logger.info).toHaveBeenCalledWith({ event: "TRIAL_REFUSED_AFTER_ACCOUNT_DELETION", userId: account.id, deletionsOnRecord: 2 });
      expect(allowed.logger.info).not.toHaveBeenCalled();
    });
  });

  it("creates the logger with the service context", () => {
    const { createLogger } = setup();

    expect(createLogger).toHaveBeenCalledWith({ context: DeletedTrialAccountService.name });
  });

  function hashesOf(account: ReturnType<typeof createUser>) {
    return {
      ...hashAccount(SECRET, account),
      fingerprintHash: hashFingerprint(SECRET, account.lastFingerprint),
      browserIdHash: hashBrowserId(SECRET, account.lastBrowserId)
    };
  }

  function trialWallet() {
    return createUserWallet({ isTrialing: true, activatedAt: new Date() });
  }

  function deletion(overrides: Partial<DeletedTrialAccountOutput> = {}): DeletedTrialAccountOutput {
    return {
      id: faker.string.uuid(),
      identityHash: faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }),
      emailHash: faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }),
      fingerprintHash: faker.string.hexadecimal({ length: 64, casing: "lower", prefix: "" }),
      browserIdHash: null,
      walletAddress: createAkashAddress(),
      refusedUserId: null,
      createdAt: NOW,
      ...overrides
    };
  }

  function setupBrowserIdOnlyMatch(input: { browserMatchMode: "off" | "report" | "enforce" }) {
    const context = setup(input);
    const account = createUser({ lastBrowserId: BROWSER_ID });
    context.repository.findByAnyHashSince.mockImplementation(async hashes => (hashes.browserIdHash ? [deletion({ createdAt: subHours(NOW, 1) })] : []));

    return { ...context, account };
  }

  function setup(
    input: {
      memoryDays?: number;
      cooldownHours?: number;
      maxReturns?: number;
      matchesFingerprint?: boolean;
      browserMatchMode?: "off" | "report" | "enforce";
      deletionAgesInHours?: number[];
      e2eEmailDomain?: string;
    } = {}
  ) {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });

    const deletions = (input.deletionAgesInHours ?? []).map(ageInHours => deletion({ createdAt: subHours(NOW, ageInHours) }));
    const repository = mock<DeletedTrialAccountRepository>();
    repository.findByAnyHashSince.mockResolvedValue(deletions);
    repository.markRefusedOnce.mockResolvedValue(true);

    const config = mockConfigService<WorkloadAbuseConfigService>({
      WORKLOAD_ABUSE_ACCOUNT_HASH_SECRET: SECRET,
      WORKLOAD_ABUSE_DELETED_TRIAL_MEMORY_DAYS: input.memoryDays ?? MEMORY_DAYS,
      WORKLOAD_ABUSE_DELETED_TRIAL_COOLDOWN_HOURS: input.cooldownHours ?? COOLDOWN_HOURS,
      WORKLOAD_ABUSE_DELETED_TRIAL_MAX_RETURNS: input.maxReturns ?? MAX_RETURNS,
      WORKLOAD_ABUSE_DELETED_TRIAL_MATCH_FINGERPRINT: input.matchesFingerprint ?? true,
      WORKLOAD_ABUSE_E2E_EMAIL_DOMAIN: input.e2eEmailDomain,
      WORKLOAD_ABUSE_DELETED_TRIAL_BROWSER_MATCH_MODE: input.browserMatchMode ?? "report"
    });
    const jobQueueService = mock<JobQueueService>();
    const txService = mock<TxService>();
    txService.transaction.mockImplementation(async callback => await callback());
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);
    const service = new DeletedTrialAccountService(repository, config, jobQueueService, txService, createLogger);

    return { service, repository, jobQueueService, txService, logger, createLogger, deletions };
  }
});
