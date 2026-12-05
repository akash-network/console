import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { UserWalletRepository } from "@src/billing/repositories";
import type { StripeTransactionRepository } from "@src/billing/repositories/stripe-transaction/stripe-transaction.repository";
import type { CreateLogger } from "@src/core";
import type { JobQueueService } from "@src/core";
import type { UserOutput, UserRepository } from "@src/user/repositories";
import { HELD_SIGNUP_BLOCK_REASON } from "@src/workload-abuse/lib/domain-block-reason/domain-block-reason";
import type { BlockedEmailDomainRepository } from "@src/workload-abuse/repositories/blocked-email-domain/blocked-email-domain.repository";
import type { WorkloadAbuseDetectionRepository } from "@src/workload-abuse/repositories/workload-abuse-detection/workload-abuse-detection.repository";
import type { BlockedEmailDomainService } from "@src/workload-abuse/services/blocked-email-domain/blocked-email-domain.service";
import type { EmailDomainMailProfileService } from "@src/workload-abuse/services/email-domain-mail-profile/email-domain-mail-profile.service";
import { LockBlockedDomainWallet } from "@src/workload-abuse/services/lock-blocked-domain-wallet/lock-blocked-domain-wallet.handler";
import type { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import type { WorkloadAbuseInstrumentationService } from "@src/workload-abuse/services/workload-abuse-instrumentation/workload-abuse-instrumentation.service";
import { DOMAIN_BLOCK_REASON, EmailDomainBlockService } from "./email-domain-block.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createBlockedEmailDomain } from "@test/seeders/blocked-email-domain.seeder";
import { createUser } from "@test/seeders/user.seeder";
import { createInitializedUserWallet } from "@test/seeders/user-wallet.seeder";

describe(EmailDomainBlockService.name, () => {
  describe("blockDomainOf", () => {
    it("blocks the domain of the wallet it was given", async () => {
      const { service, wallet, blockedEmailDomainRepository, instrumentation } = setup({ email: "miner@attacker.com" });

      await service.blockDomainOf(wallet);

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith({
        domain: "attacker.com",
        reason: DOMAIN_BLOCK_REASON,
        triggeredByUserId: wallet.userId
      });
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("blocked");
    });

    it("primes the lookup cache so the sweep does not wait out a stale negative", async () => {
      const { service, wallet, blockedEmailDomainService } = setup({ email: "miner@attacker.com" });

      await service.blockDomainOf(wallet);

      expect(blockedEmailDomainService.rememberBlocked).toHaveBeenCalledWith("attacker.com");
    });

    it("records the mail servers of the domain it blocks, so siblings on the same server match it", async () => {
      const { service, wallet, emailDomainMailProfileService } = setup({ email: "miner@eu.attacker.com" });

      await service.blockDomainOf(wallet);

      expect(emailDomainMailProfileService.recordProfile).toHaveBeenCalledWith("attacker.com");
    });

    it("records no mail servers for a domain it leaves unblocked", async () => {
      const dryRun = setup({ email: "miner@attacker.com", mode: "detect" });
      const raced = setup({ email: "miner@attacker.com", raceWinner: "allowed" });
      const paid = setup({ email: "miner@attacker.com", hasPaidUser: true });

      await dryRun.service.blockDomainOf(dryRun.wallet);
      await raced.service.blockDomainOf(raced.wallet);
      await paid.service.blockDomainOf(paid.wallet);

      expect(dryRun.emailDomainMailProfileService.recordProfile).not.toHaveBeenCalled();
      expect(raced.emailDomainMailProfileService.recordProfile).not.toHaveBeenCalled();
      expect(paid.emailDomainMailProfileService.recordProfile).not.toHaveBeenCalled();
    });

    it("blocks the normalized domain of a mixed-case address", async () => {
      const { service, wallet, blockedEmailDomainRepository } = setup({ email: "Miner@Attacker.COM" });

      await service.blockDomainOf(wallet);

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith(expect.objectContaining({ domain: "attacker.com" }));
    });

    describe("when the address is on a subdomain", () => {
      it("blocks the registrable domain and primes the lookup cache for it", async () => {
        const { service, wallet, blockedEmailDomainRepository, blockedEmailDomainService } = setup({ email: "miner@eu.mail.attacker.co.uk" });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith({
          domain: "attacker.co.uk",
          reason: DOMAIN_BLOCK_REASON,
          triggeredByUserId: wallet.userId
        });
        expect(blockedEmailDomainService.rememberBlocked).toHaveBeenCalledWith("attacker.co.uk");
      });

      it("evaluates every guardrail on the registrable domain", async () => {
        const { service, wallet, userRepository, stripeTransactionRepository, detectionRepository } = setup({
          email: "miner@mail.attacker.com",
          minAccountAgeDays: 45
        });

        await service.blockDomainOf(wallet);

        expect(stripeTransactionRepository.hasPaidUserWithEmailDomain).toHaveBeenCalledWith("attacker.com");
        expect(userRepository.hasEstablishedUserWithEmailDomain).toHaveBeenCalledWith("attacker.com", 45, wallet.userId);
        expect(detectionRepository.hasEnforcedSignatureMatchByAnotherMailbox).toHaveBeenCalledWith("attacker.com", wallet.userId);
      });

      it("sweeps the siblings on the registrable domain", async () => {
        const { service, wallet, userWalletRepository, jobQueueService } = setup({
          email: "miner@mail.attacker.com",
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", expect.anything());
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.7"
        });
      });

      it("skips as allowlisted when an operator allowed the address's own subdomain", async () => {
        const { service, wallet, blockedEmailDomainRepository, instrumentation } = setup({
          email: "someone@mail.customer.com",
          existing: createBlockedEmailDomain({ domain: "mail.customer.com", status: "allowed" })
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenCalledTimes(1);
        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenCalledWith("mail.customer.com");
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "allowlisted");
      });

      it("skips as already blocked when the registrable domain is the nearest block, without a second lookup", async () => {
        const { service, wallet, blockedEmailDomainRepository, instrumentation } = setup({
          email: "miner@mail.attacker.com",
          existing: createBlockedEmailDomain({ domain: "attacker.com", status: "blocked" })
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenCalledTimes(1);
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "already_blocked");
      });

      it("still blocks the registrable domain when only the address's subdomain is blocked", async () => {
        const { service, wallet, blockedEmailDomainRepository } = setup({
          email: "miner@eu.mail.attacker.com",
          existing: createBlockedEmailDomain({ domain: "mail.attacker.com", status: "blocked" })
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenNthCalledWith(1, "eu.mail.attacker.com");
        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenNthCalledWith(2, "attacker.com");
        expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith(expect.objectContaining({ domain: "attacker.com" }));
      });

      it("skips as allowlisted when the registrable domain is allowed above a blocked subdomain", async () => {
        const { service, wallet, blockedEmailDomainRepository, instrumentation } = setup({
          email: "miner@eu.mail.customer.com",
          existing: createBlockedEmailDomain({ domain: "mail.customer.com", status: "blocked" }),
          registrableRule: createBlockedEmailDomain({ domain: "customer.com", status: "allowed" })
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "allowlisted");
      });

      it("logs the dry run with both the registrable domain and the address's domain", async () => {
        const { service, wallet, logger } = setup({ email: "miner@mail.attacker.com", mode: "detect" });

        await service.blockDomainOf(wallet);

        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_DRY_RUN", domain: "attacker.com", emailDomain: "mail.attacker.com" })
        );
      });
    });

    describe("guardrails", () => {
      it("skips with no_domain when the wallet's owner no longer exists", async () => {
        const { service, wallet, instrumentation, logger } = setup({ userMissing: true });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "no_domain");
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED", reason: "no_domain", walletId: wallet.id, userId: wallet.userId })
        );
      });

      it.each([["miner@co.uk"], ["miner@github.io"]])("never blocks %s, whose domain is a public suffix", async email => {
        const { service, wallet, blockedEmailDomainRepository, instrumentation, logger } = setup({ email });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.findNearestRule).not.toHaveBeenCalled();
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "public_suffix");
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({
            event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED",
            reason: "public_suffix",
            emailDomain: email.split("@")[1],
            userId: wallet.userId
          })
        );
      });

      it("blocks a domain registered under a private suffix rather than the suffix", async () => {
        const { service, wallet, blockedEmailDomainRepository } = setup({ email: "miner@mail.attacker.github.io" });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith(expect.objectContaining({ domain: "attacker.github.io" }));
      });

      it("skips an address on a subdomain of a public email provider", async () => {
        const { service, wallet, instrumentation } = setup({ email: "someone@mail.gmail.com" });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "public_provider");
      });

      it.each([
        { reason: "no_domain", input: { email: null } },
        { reason: "public_provider", input: { email: "miner@gmail.com" } },
        { reason: "allowlisted", input: { existing: createBlockedEmailDomain({ domain: "attacker.com", status: "allowed" }) } },
        { reason: "domain_has_paid_user", input: { hasPaidUser: true } },
        { reason: "domain_predates_attack", input: { hasEstablishedUser: true } }
      ])("skips with $reason and writes nothing, even once another account on the domain is caught", async ({ reason, input }) => {
        const { service, wallet, blockedEmailDomainRepository, instrumentation } = setup({ email: "miner@attacker.com", anotherAccountCaught: true, ...input });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", reason);
      });

      it("does not sweep siblings of a domain an operator has allowed", async () => {
        const { service, wallet, jobQueueService } = setup({
          email: "miner@customer.com",
          existing: createBlockedEmailDomain({ domain: "customer.com", status: "allowed" }),
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      });

      it("sweeps siblings of a domain that is already blocked, because the first sweep can have missed one", async () => {
        const { service, wallet, blockedEmailDomainRepository, jobQueueService, instrumentation } = setup({
          email: "miner@attacker.com",
          existing: createBlockedEmailDomain({ domain: "attacker.com", status: "blocked" }),
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "already_blocked");
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.7"
        });
      });

      it("sweeps the siblings of the blocked parent domain when the address is on its subdomain", async () => {
        const { service, wallet, blockedEmailDomainRepository, userWalletRepository, instrumentation } = setup({
          email: "miner@mail.attacker.com",
          existing: createBlockedEmailDomain({ domain: "attacker.com", status: "blocked" })
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.findNearestRule).toHaveBeenCalledWith("mail.attacker.com");
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "already_blocked");
        expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", expect.anything());
      });

      it("checks the paid guardrail before the age guardrail", async () => {
        const { service, wallet, userRepository } = setup({ email: "miner@attacker.com", hasPaidUser: true });

        await service.blockDomainOf(wallet);

        expect(userRepository.hasEstablishedUserWithEmailDomain).not.toHaveBeenCalled();
      });

      it("asks for established accounts using the configured window", async () => {
        const { service, wallet, userRepository } = setup({ email: "miner@attacker.com", minAccountAgeDays: 45 });

        await service.blockDomainOf(wallet);

        expect(userRepository.hasEstablishedUserWithEmailDomain).toHaveBeenCalledWith("attacker.com", 45, wallet.userId);
      });

      it("does not let the caught account vouch for its own domain", async () => {
        const { service, wallet, userRepository, blockedEmailDomainRepository } = setup({ email: "miner@attacker.com", hasEstablishedUser: false });

        await service.blockDomainOf(wallet);

        expect(userRepository.hasEstablishedUserWithEmailDomain).toHaveBeenCalledWith("attacker.com", expect.any(Number), wallet.userId);
        expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalled();
      });
    });

    describe("when no other account on the domain has been caught", () => {
      it("leaves the domain unblocked and its other trial wallets unlocked", async () => {
        const { service, wallet, blockedEmailDomainRepository, blockedEmailDomainService, jobQueueService, instrumentation } = setup({
          email: "miner@attacker.com",
          anotherAccountCaught: false,
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(blockedEmailDomainService.rememberBlocked).not.toHaveBeenCalled();
        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "awaiting_second_account");
      });

      it("records no dry run in detect mode", async () => {
        const { service, wallet, instrumentation } = setup({ email: "miner@attacker.com", anotherAccountCaught: false, mode: "detect" });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).not.toHaveBeenCalledWith("dry_run");
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "awaiting_second_account");
      });
    });

    describe("when another account on the domain has been caught", () => {
      it("looks for it on the normalized domain, apart from the caught wallet's own user", async () => {
        const { service, wallet, detectionRepository } = setup({ email: "Miner@Attacker.COM" });

        await service.blockDomainOf(wallet);

        expect(detectionRepository.hasEnforcedSignatureMatchByAnotherMailbox).toHaveBeenCalledWith("attacker.com", wallet.userId);
      });

      it("blocks the domain and locks its other trial wallets", async () => {
        const { service, wallet, blockedEmailDomainRepository, jobQueueService } = setup({
          email: "miner@attacker.com",
          anotherAccountCaught: true,
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith(expect.objectContaining({ domain: "attacker.com" }));
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.7"
        });
      });
    });

    describe("in detect mode", () => {
      it("evaluates the guardrails but writes nothing and sweeps nothing", async () => {
        const { service, wallet, blockedEmailDomainRepository, jobQueueService, instrumentation, userRepository } = setup({
          email: "miner@attacker.com",
          mode: "detect",
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(userRepository.hasEstablishedUserWithEmailDomain).toHaveBeenCalled();
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("dry_run");
      });
    });

    describe("sibling sweep", () => {
      it("enqueues one wipe per sibling, keyed by wallet", async () => {
        const { service, wallet, jobQueueService } = setup({
          email: "miner@attacker.com",
          siblings: [
            { walletId: 7, userId: "user-7" },
            { walletId: 9, userId: "user-9" }
          ]
        });

        await service.blockDomainOf(wallet);

        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.7"
        });
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 9, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.9"
        });
      });

      it("excludes the wallet that triggered the block and bounds the query by the configured limit", async () => {
        const { service, wallet, userWalletRepository } = setup({ email: "miner@attacker.com", maxSiblings: 50 });

        await service.blockDomainOf(wallet);

        expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", {
          excludeWalletId: wallet.id,
          limit: 51
        });
      });

      it("skips a sibling whose wipe is already queued", async () => {
        const { service, wallet, jobQueueService } = setup({
          email: "miner@attacker.com",
          siblings: [{ walletId: 7, userId: "user-7" }],
          pendingKeys: ["lockBlockedDomainWallet.7"]
        });

        await service.blockDomainOf(wallet);

        expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      });

      it("keeps enqueuing the rest when one sibling fails, then rethrows so the sweep is retried", async () => {
        const { service, wallet, jobQueueService, logger } = setup({
          email: "miner@attacker.com",
          siblings: [
            { walletId: 7, userId: "user-7" },
            { walletId: 9, userId: "user-9" }
          ]
        });
        jobQueueService.enqueue.mockRejectedValueOnce(new Error("queue unavailable"));

        await expect(service.blockDomainOf(wallet)).rejects.toThrow("queue unavailable");

        expect(jobQueueService.enqueue).toHaveBeenCalledTimes(2);
        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 9, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.9"
        });
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "BLOCKED_DOMAIN_SIBLING_ENQUEUE_FAILED", walletId: 7 }));
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "BLOCKED_DOMAIN_SIBLINGS_SWEPT", enqueued: 1, failed: 1 }));
      });

      it("records reaching the sibling limit, because a match that broad needs a human", async () => {
        const { service, wallet, instrumentation, jobQueueService } = setup({
          email: "miner@attacker.com",
          maxSiblings: 2,
          siblings: [
            { walletId: 7, userId: "user-7" },
            { walletId: 9, userId: "user-9" },
            { walletId: 11, userId: "user-11" }
          ]
        });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("sibling_limit_reached");
        expect(jobQueueService.enqueue).toHaveBeenCalledTimes(2);
        expect(jobQueueService.enqueue).not.toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 11, domain: "attacker.com" }), expect.anything());
      });

      it("leaves the limit unrecorded for a domain holding exactly as many siblings as the limit allows", async () => {
        const { service, wallet, instrumentation, jobQueueService } = setup({
          email: "miner@attacker.com",
          maxSiblings: 2,
          siblings: [
            { walletId: 7, userId: "user-7" },
            { walletId: 9, userId: "user-9" }
          ]
        });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).not.toHaveBeenCalledWith("sibling_limit_reached");
        expect(jobQueueService.enqueue).toHaveBeenCalledTimes(2);
      });

      it("does not record the limit when fewer siblings came back than the limit allows", async () => {
        const { service, wallet, instrumentation } = setup({ email: "miner@attacker.com", maxSiblings: 2, siblings: [{ walletId: 7, userId: "user-7" }] });

        await service.blockDomainOf(wallet);

        expect(instrumentation.recordDomainBlock).not.toHaveBeenCalledWith("sibling_limit_reached");
      });
    });

    describe("when another pod wrote the row first", () => {
      it("still sweeps the siblings", async () => {
        const { service, wallet, jobQueueService } = setup({
          email: "miner@attacker.com",
          raceWinner: "blocked",
          siblings: [{ walletId: 7, userId: "user-7" }]
        });

        await service.blockDomainOf(wallet);

        expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
          singletonKey: "lockBlockedDomainWallet.7"
        });
      });

      it("primes the lookup cache with the block that won, so signups on this pod stop waiting out a stale negative", async () => {
        const { service, wallet, blockedEmailDomainService, instrumentation, logger } = setup({ email: "miner@attacker.com", raceWinner: "blocked" });

        await service.blockDomainOf(wallet);

        expect(blockedEmailDomainService.rememberBlocked).toHaveBeenCalledWith("attacker.com");
        expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("raced");
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_RACED", domain: "attacker.com" }));
      });

      it.each([{ raceWinner: "allowed" as const }, { raceWinner: "gone" as const }])(
        "leaves the domain alone when the row that won is $raceWinner",
        async ({ raceWinner }) => {
          const { service, wallet, blockedEmailDomainService, jobQueueService, instrumentation } = setup({
            email: "miner@attacker.com",
            raceWinner,
            siblings: [{ walletId: 7, userId: "user-7" }]
          });

          await service.blockDomainOf(wallet);

          expect(blockedEmailDomainService.rememberBlocked).not.toHaveBeenCalled();
          expect(jobQueueService.enqueue).not.toHaveBeenCalled();
          expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "allowlisted");
        }
      );
    });

    it("lets a failure through, so the queue retries the block rather than losing it", async () => {
      const { service, wallet } = setup({ email: "miner@attacker.com", lookupError: new Error("connection terminated") });

      await expect(service.blockDomainOf(wallet)).rejects.toThrow("connection terminated");
    });
  });

  describe("blockDomainOfHeldSignup", () => {
    const EVIDENCE = { signal: "mail_server_shared_with_blocked_domain", blockedDomain: "farm-sibling.com" } as const;
    const heldSignupOf = (user: UserOutput) => ({ userId: user.id, emailDomain: user.email?.split("@")[1] ?? "", evidence: EVIDENCE });

    it("blocks the held user's registrable domain without waiting for a second caught account", async () => {
      const { service, user, blockedEmailDomainRepository, detectionRepository, instrumentation, logger } = setup({ email: "farmer@eu.attacker.com" });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith({
        domain: "attacker.com",
        reason: HELD_SIGNUP_BLOCK_REASON,
        triggeredByUserId: user.id
      });
      expect(detectionRepository.hasEnforcedSignatureMatchByAnotherMailbox).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("blocked");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "EMAIL_DOMAIN_AUTO_BLOCKED",
        trigger: "held_signup",
        signal: EVIDENCE.signal,
        blockedDomain: EVIDENCE.blockedDomain,
        userId: user.id,
        domain: "attacker.com",
        emailDomain: "eu.attacker.com"
      });
    });

    it("records the blocked domain's mail servers and locks every trial wallet on it", async () => {
      const { service, user, emailDomainMailProfileService, userWalletRepository, jobQueueService } = setup({
        email: "farmer@attacker.com",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(emailDomainMailProfileService.recordProfile).toHaveBeenCalledWith("attacker.com");
      expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", { excludeWalletId: undefined, limit: 201 });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
        singletonKey: "lockBlockedDomainWallet.7"
      });
    });

    it("follows its own mode rather than the workload block's", async () => {
      const { service, user, blockedEmailDomainRepository } = setup({ email: "farmer@attacker.com", mode: "detect", heldSignupMode: "enforce" });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalled();
    });

    it("logs the block it would have placed in report mode and writes or locks nothing", async () => {
      const { service, user, blockedEmailDomainRepository, jobQueueService, instrumentation, logger } = setup({
        email: "farmer@attacker.com",
        heldSignupMode: "report",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("dry_run");
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_DRY_RUN", trigger: "held_signup", domain: "attacker.com" })
      );
    });

    it("does nothing at all when switched off", async () => {
      const { service, user, userRepository, instrumentation } = setup({ email: "farmer@attacker.com", heldSignupMode: "off" });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(userRepository.findById).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).not.toHaveBeenCalled();
    });

    it("locks the trial wallets of a domain that is already blocked, but only when enforcing", async () => {
      const blocked = createBlockedEmailDomain({ domain: "attacker.com", status: "blocked" });
      const siblings = [{ walletId: 7, userId: "user-7" }];
      const enforcing = setup({ email: "farmer@attacker.com", existing: blocked, siblings });
      const reporting = setup({ email: "farmer@attacker.com", existing: blocked, siblings, heldSignupMode: "report" });

      await enforcing.service.blockDomainOfHeldSignup(heldSignupOf(enforcing.user));
      await reporting.service.blockDomainOfHeldSignup(heldSignupOf(reporting.user));

      expect(enforcing.jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
        singletonKey: "lockBlockedDomainWallet.7"
      });
      expect(enforcing.blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(reporting.jobQueueService.enqueue).not.toHaveBeenCalled();
    });

    it("keeps the guardrails that protect a real organisation's domain", async () => {
      const paid = setup({ email: "farmer@attacker.com", hasPaidUser: true });
      const established = setup({ email: "farmer@attacker.com", hasEstablishedUser: true });
      const allowed = setup({ email: "farmer@attacker.com", existing: createBlockedEmailDomain({ domain: "attacker.com", status: "allowed" }) });
      const publicProvider = setup({ email: "farmer@gmail.com" });

      await paid.service.blockDomainOfHeldSignup(heldSignupOf(paid.user));
      await established.service.blockDomainOfHeldSignup(heldSignupOf(established.user));
      await allowed.service.blockDomainOfHeldSignup(heldSignupOf(allowed.user));
      await publicProvider.service.blockDomainOfHeldSignup(heldSignupOf(publicProvider.user));

      expect(paid.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "domain_has_paid_user");
      expect(established.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "domain_predates_attack");
      expect(established.userRepository.hasEstablishedUserWithEmailDomain).toHaveBeenCalledWith("attacker.com", 30, established.user.id);
      expect(allowed.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "allowlisted");
      expect(publicProvider.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "public_provider");
      for (const { blockedEmailDomainRepository } of [paid, established, allowed, publicProvider]) {
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      }
    });

    it("leaves alone the domain a held user's address moved to after the hold assessed another", async () => {
      const { service, user, userRepository, blockedEmailDomainRepository, jobQueueService, instrumentation, logger } = setup({
        email: "farmer@victim.com",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfHeldSignup({ userId: user.id, emailDomain: "attacker.com", evidence: EVIDENCE });

      expect(blockedEmailDomainRepository.findNearestRule).not.toHaveBeenCalled();
      expect(userRepository.hasEstablishedUserWithEmailDomain).not.toHaveBeenCalled();
      expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "email_changed");
      expect(logger.info).toHaveBeenCalledWith({
        event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED",
        reason: "email_changed",
        trigger: "held_signup",
        signal: EVIDENCE.signal,
        blockedDomain: EVIDENCE.blockedDomain,
        userId: user.id,
        emailDomain: "victim.com",
        assessedEmailDomain: "attacker.com"
      });
    });

    it("treats a move to another subdomain of the same registrable domain as a changed address", async () => {
      const { service, user, blockedEmailDomainRepository, instrumentation } = setup({ email: "farmer@us.attacker.com" });

      await service.blockDomainOfHeldSignup({ userId: user.id, emailDomain: "eu.attacker.com", evidence: EVIDENCE });

      expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "email_changed");
    });

    it("logs a changed address in report mode too, so dropped blocks stay visible before enforcing", async () => {
      const { service, user, instrumentation } = setup({ email: "farmer@victim.com", heldSignupMode: "report" });

      await service.blockDomainOfHeldSignup({ userId: user.id, emailDomain: "attacker.com", evidence: EVIDENCE });

      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "email_changed");
      expect(instrumentation.recordDomainBlock).not.toHaveBeenCalledWith("dry_run");
    });

    it("skips a held user that no longer exists", async () => {
      const { service, user, instrumentation, logger } = setup({ userMissing: true });

      await service.blockDomainOfHeldSignup(heldSignupOf(user));

      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "no_domain");
      expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED", reason: "no_domain", userId: user.id }));
    });
  });

  describe("blockDomainOfTerminatedAccount", () => {
    it("blocks the terminated user's registrable domain without waiting for a second caught account", async () => {
      const { service, user, blockedEmailDomainRepository, detectionRepository, instrumentation, logger } = setup({
        accountStatus: "terminated",
        email: "farmer@eu.attacker.com"
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalledWith({
        domain: "attacker.com",
        reason: "account_terminated",
        triggeredByUserId: user.id
      });
      expect(detectionRepository.hasEnforcedSignatureMatchByAnotherMailbox).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("blocked");
      expect(logger.warn).toHaveBeenCalledWith({
        event: "EMAIL_DOMAIN_AUTO_BLOCKED",
        trigger: "account_terminated",
        userId: user.id,
        domain: "attacker.com",
        emailDomain: "eu.attacker.com"
      });
    });

    it("locks the domain's other trial wallets but leaves the terminated user's own to the termination's credit choice", async () => {
      const { service, user, wallet, userWalletRepository, jobQueueService } = setup({
        accountStatus: "terminated",
        email: "farmer@attacker.com",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(userWalletRepository.findOneByUserId).toHaveBeenCalledWith(user.id);
      expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", { excludeWalletId: wallet.id, limit: 201 });
      expect(jobQueueService.enqueue).toHaveBeenCalledWith(new LockBlockedDomainWallet({ walletId: 7, domain: "attacker.com" }), {
        singletonKey: "lockBlockedDomainWallet.7"
      });
    });

    it("still locks the domain's trial wallets when the terminated user has no wallet", async () => {
      const { service, user, userWalletRepository } = setup({ accountStatus: "terminated", email: "farmer@attacker.com", ownWalletMissing: true });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(userWalletRepository.findLockableTrialWalletsByEmailDomain).toHaveBeenCalledWith("attacker.com", { excludeWalletId: undefined, limit: 201 });
    });

    it("follows its own mode rather than the other blocks'", async () => {
      const { service, user, blockedEmailDomainRepository } = setup({
        accountStatus: "terminated",
        email: "farmer@attacker.com",
        mode: "detect",
        heldSignupMode: "off",
        terminatedAccountMode: "enforce"
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(blockedEmailDomainRepository.blockIfAbsent).toHaveBeenCalled();
    });

    it("logs the block it would have placed in report mode and writes or locks nothing", async () => {
      const { service, user, blockedEmailDomainRepository, jobQueueService, instrumentation, logger } = setup({
        accountStatus: "terminated",
        email: "farmer@attacker.com",
        terminatedAccountMode: "report",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("dry_run");
      expect(logger.info).toHaveBeenCalledWith({
        event: "EMAIL_DOMAIN_AUTO_BLOCK_DRY_RUN",
        trigger: "account_terminated",
        userId: user.id,
        domain: "attacker.com",
        emailDomain: "attacker.com"
      });
    });

    it("does nothing at all when switched off", async () => {
      const { service, user, userRepository, userWalletRepository, instrumentation } = setup({
        accountStatus: "terminated",
        email: "farmer@attacker.com",
        terminatedAccountMode: "off"
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(userRepository.findById).not.toHaveBeenCalled();
      expect(userWalletRepository.findOneByUserId).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).not.toHaveBeenCalled();
    });

    it("keeps the guardrails that protect a real organisation's domain", async () => {
      const paid = setup({ accountStatus: "terminated", email: "farmer@attacker.com", hasPaidUser: true });
      const established = setup({ accountStatus: "terminated", email: "farmer@attacker.com", hasEstablishedUser: true });
      const publicProvider = setup({ accountStatus: "terminated", email: "farmer@gmail.com" });

      await paid.service.blockDomainOfTerminatedAccount(paid.user.id);
      await established.service.blockDomainOfTerminatedAccount(established.user.id);
      await publicProvider.service.blockDomainOfTerminatedAccount(publicProvider.user.id);

      expect(paid.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "domain_has_paid_user");
      expect(established.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "domain_predates_attack");
      expect(publicProvider.instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "public_provider");
      for (const { blockedEmailDomainRepository } of [paid, established, publicProvider]) {
        expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      }
    });

    it("leaves the domain alone when staff reinstated the account before the job ran", async () => {
      const { service, user, blockedEmailDomainRepository, jobQueueService, instrumentation, logger } = setup({
        accountStatus: "active",
        email: "farmer@attacker.com",
        siblings: [{ walletId: 7, userId: "user-7" }]
      });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(blockedEmailDomainRepository.findNearestRule).not.toHaveBeenCalled();
      expect(blockedEmailDomainRepository.blockIfAbsent).not.toHaveBeenCalled();
      expect(jobQueueService.enqueue).not.toHaveBeenCalled();
      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "account_status_changed");
      expect(logger.info).toHaveBeenCalledWith({
        event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED",
        reason: "account_status_changed",
        trigger: "account_terminated",
        userId: user.id,
        accountStatus: "active"
      });
    });

    it("logs a reinstated account in report mode too, so withdrawn terminations stay visible before enforcing", async () => {
      const { service, user, instrumentation } = setup({ accountStatus: "suspended", email: "farmer@attacker.com", terminatedAccountMode: "report" });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "account_status_changed");
      expect(instrumentation.recordDomainBlock).not.toHaveBeenCalledWith("dry_run");
    });

    it("skips a terminated user that no longer exists", async () => {
      const { service, user, instrumentation, logger } = setup({ userMissing: true });

      await service.blockDomainOfTerminatedAccount(user.id);

      expect(instrumentation.recordDomainBlock).toHaveBeenCalledWith("skipped", "account_status_changed");
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "EMAIL_DOMAIN_AUTO_BLOCK_SKIPPED", reason: "account_status_changed", userId: user.id, accountStatus: undefined })
      );
    });
  });

  function setup(input?: {
    accountStatus?: UserOutput["accountStatus"];
    email?: string | null;
    existing?: ReturnType<typeof createBlockedEmailDomain>;
    registrableRule?: ReturnType<typeof createBlockedEmailDomain>;
    hasPaidUser?: boolean;
    hasEstablishedUser?: boolean;
    anotherAccountCaught?: boolean;
    siblings?: Array<{ walletId: number; userId: string }>;
    pendingKeys?: string[];
    mode?: "detect" | "enforce";
    heldSignupMode?: "off" | "report" | "enforce";
    terminatedAccountMode?: "off" | "report" | "enforce";
    maxSiblings?: number;
    minAccountAgeDays?: number;
    raceWinner?: "blocked" | "allowed" | "gone";
    lookupError?: Error;
    userMissing?: boolean;
    ownWalletMissing?: boolean;
  }) {
    const raceWinner =
      input?.raceWinner && input.raceWinner !== "gone" ? createBlockedEmailDomain({ domain: "attacker.com", status: input.raceWinner }) : undefined;
    const wallet = createInitializedUserWallet({ isTrialing: true });
    const user = createUser({
      id: wallet.userId,
      accountStatus: input?.accountStatus,
      email: input?.email === undefined ? "miner@attacker.com" : (input.email as string)
    });

    const userRepository = mock<UserRepository>({
      findById: input?.lookupError ? vi.fn().mockRejectedValue(input.lookupError) : vi.fn().mockResolvedValue(input?.userMissing ? undefined : user),
      hasEstablishedUserWithEmailDomain: vi.fn().mockResolvedValue(input?.hasEstablishedUser ?? false)
    });
    const userWalletRepository = mock<UserWalletRepository>({
      findOneByUserId: vi.fn().mockResolvedValue(input?.ownWalletMissing ? undefined : wallet),
      findLockableTrialWalletsByEmailDomain: vi.fn().mockResolvedValue(input?.siblings ?? [])
    });
    const stripeTransactionRepository = mock<StripeTransactionRepository>({
      hasPaidUserWithEmailDomain: vi.fn().mockResolvedValue(input?.hasPaidUser ?? false)
    });
    const blockedEmailDomainRepository = mock<BlockedEmailDomainRepository>({
      findNearestRule: vi.fn().mockResolvedValueOnce(input?.existing).mockResolvedValue(input?.registrableRule),
      findByDomain: vi.fn().mockResolvedValue(raceWinner),
      blockIfAbsent: vi.fn().mockResolvedValue(input?.raceWinner ? undefined : createBlockedEmailDomain())
    });
    const blockedEmailDomainService = mock<BlockedEmailDomainService>();
    const emailDomainMailProfileService = mock<EmailDomainMailProfileService>();
    const detectionRepository = mock<WorkloadAbuseDetectionRepository>({
      hasEnforcedSignatureMatchByAnotherMailbox: vi.fn().mockResolvedValue(input?.anotherAccountCaught ?? true)
    });
    const jobQueueService = mock<JobQueueService>({
      findPendingSingletonKeys: vi.fn().mockResolvedValue(new Set(input?.pendingKeys ?? [])),
      enqueue: vi.fn().mockResolvedValue("job-id")
    });
    const config = mockConfigService<WorkloadAbuseConfigService>({
      WORKLOAD_ABUSE_DOMAIN_BLOCK_MODE: input?.mode ?? "enforce",
      WORKLOAD_ABUSE_HELD_SIGNUP_DOMAIN_BLOCK_MODE: input?.heldSignupMode ?? "enforce",
      WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE: input?.terminatedAccountMode ?? "enforce",
      WORKLOAD_ABUSE_DOMAIN_BLOCK_MAX_SIBLINGS: input?.maxSiblings ?? 200,
      WORKLOAD_ABUSE_DOMAIN_BLOCK_MIN_ACCOUNT_AGE_DAYS: input?.minAccountAgeDays ?? 30
    });
    const instrumentation = mock<WorkloadAbuseInstrumentationService>();
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    const service = new EmailDomainBlockService(
      userRepository,
      userWalletRepository,
      stripeTransactionRepository,
      blockedEmailDomainRepository,
      blockedEmailDomainService,
      emailDomainMailProfileService,
      detectionRepository,
      jobQueueService,
      config,
      instrumentation,
      createLogger
    );

    return {
      service,
      wallet,
      user,
      userRepository,
      userWalletRepository,
      stripeTransactionRepository,
      blockedEmailDomainRepository,
      blockedEmailDomainService,
      emailDomainMailProfileService,
      detectionRepository,
      jobQueueService,
      config,
      instrumentation,
      logger
    };
  }
});
