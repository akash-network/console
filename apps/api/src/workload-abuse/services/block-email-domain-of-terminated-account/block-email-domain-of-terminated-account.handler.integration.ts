import { mock } from "@akashnetwork/dev-config/test/mock";
import { AuthzHttpService, DeploymentHttpService } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { JOB_NAME } from "@src/core";
import type { UserInput } from "@src/user/repositories";
import {
  BlockEmailDomainOfTerminatedAccount,
  blockEmailDomainOfTerminatedAccountKeyFor
} from "@src/workload-abuse/events/block-email-domain-of-terminated-account";
import { BLOCKED_DOMAIN_LOCK_REASON } from "@src/workload-abuse/lib/abuse-lock-reason/abuse-lock-reason";
import { BlockedEmailDomainRepository } from "@src/workload-abuse/repositories/blocked-email-domain/blocked-email-domain.repository";
import { TERMINATED_ACCOUNT_BLOCK_REASON } from "@src/workload-abuse/services/email-domain-block/email-domain-block.service";
import { EmailDomainMailProfileService } from "@src/workload-abuse/services/email-domain-mail-profile/email-domain-mail-profile.service";
import {
  LockBlockedDomainWallet,
  LockBlockedDomainWalletHandler,
  lockBlockedDomainWalletKeyFor
} from "@src/workload-abuse/services/lock-blocked-domain-wallet/lock-blocked-domain-wallet.handler";
import { WorkloadAbuseConfigService } from "@src/workload-abuse/services/workload-abuse-config/workload-abuse-config.service";
import { BlockEmailDomainOfTerminatedAccountHandler } from "./block-email-domain-of-terminated-account.handler";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const jobWorkers = useJobWorkers(() => [container.resolve(BlockEmailDomainOfTerminatedAccountHandler), container.resolve(LockBlockedDomainWalletHandler)]);

describe(BlockEmailDomainOfTerminatedAccountHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks the terminated account's domain and locks the other trials on it, but not its own", async () => {
    const { domain, seedTrial, runDomainBlock, findDomain, findWallet, findSiblingLocks } = await setup({ mode: "enforce" });
    const sibling = await seedTrial(`first@${domain}`);
    const terminated = await seedTrial(`second@${domain}`, { accountStatus: "terminated" });

    await runDomainBlock(terminated.user.id);

    expect(await findDomain()).toMatchObject({
      status: "blocked",
      source: "auto",
      reason: TERMINATED_ACCOUNT_BLOCK_REASON,
      triggeredByUserId: terminated.user.id
    });
    await expectJobCompleted(LockBlockedDomainWallet[JOB_NAME], { singletonKey: lockBlockedDomainWalletKeyFor(sibling.wallet.id) });
    expect(await findWallet(sibling.wallet.id)).toMatchObject({ isTrialing: false, abuseLockedReason: BLOCKED_DOMAIN_LOCK_REASON });
    expect(await findSiblingLocks(terminated.wallet.id)).toEqual([]);
    expect(await findWallet(terminated.wallet.id)).toMatchObject({ isTrialing: true, abuseLockedReason: null });
  });

  it("writes nothing and locks nothing in report mode", async () => {
    const { domain, seedTrial, runDomainBlock, findDomain, findSiblingLocks } = await setup({ mode: "report" });
    const sibling = await seedTrial(`first@${domain}`);
    const terminated = await seedTrial(`second@${domain}`, { accountStatus: "terminated" });

    await runDomainBlock(terminated.user.id);

    expect(await findDomain()).toBeUndefined();
    expect(await findSiblingLocks(sibling.wallet.id)).toEqual([]);
  });

  it("leaves a domain alone that an account older than the attack vouches for", async () => {
    const { domain, seedTrial, runDomainBlock, findDomain, findSiblingLocks } = await setup({ mode: "enforce" });
    const established = await seedTrial(`founder@${domain}`, {
      createdAt: faker.date.past({ years: 1, refDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) })
    });
    const terminated = await seedTrial(`second@${domain}`, { accountStatus: "terminated" });

    await runDomainBlock(terminated.user.id);

    expect(await findDomain()).toBeUndefined();
    expect(await findSiblingLocks(established.wallet.id)).toEqual([]);
  });

  it("leaves the domain and its other trials alone when staff reinstated the account before the job ran", async () => {
    const { domain, seedTrial, runDomainBlock, findDomain, findSiblingLocks } = await setup({ mode: "enforce" });
    const sibling = await seedTrial(`first@${domain}`);
    const reinstated = await seedTrial(`second@${domain}`, { accountStatus: "active" });

    await runDomainBlock(reinstated.user.id);

    expect(await findDomain()).toBeUndefined();
    expect(await findSiblingLocks(sibling.wallet.id)).toEqual([]);
  });

  async function setup(input: { mode: "report" | "enforce" }) {
    const { enqueue, startWorkers } = await jobWorkers();
    const userWalletRepository = container.resolve(UserWalletRepository);
    const blockedEmailDomainRepository = container.resolve(BlockedEmailDomainRepository);
    const domain = `${faker.string.alpha({ length: 12, casing: "lower" })}.test`;

    const config = container.resolve(WorkloadAbuseConfigService);
    const readConfig = config.get.bind(config);
    vi.spyOn(config, "get").mockImplementation((key =>
      key === "WORKLOAD_ABUSE_TERMINATED_ACCOUNT_DOMAIN_BLOCK_MODE" ? input.mode : readConfig(key)) as typeof config.get);

    vi.spyOn(container.resolve(EmailDomainMailProfileService), "recordProfile").mockResolvedValue(true);
    vi.spyOn(container.resolve(TxManagerService), "getFundingWalletAddress").mockResolvedValue(createAkashAddress());
    vi.spyOn(container.resolve(AuthzHttpService), "hasDepositDeploymentGrant").mockResolvedValue(true);
    vi.spyOn(container.resolve(AuthzHttpService), "hasFeeAllowance").mockResolvedValue(true);
    vi.spyOn(container.resolve(DeploymentHttpService), "findAll").mockResolvedValue({ deployments: [], pagination: { next_key: null, total: "0" } });
    vi.spyOn(container.resolve(ManagedSignerService), "executeFundingTx").mockResolvedValue(
      mock<Awaited<ReturnType<ManagedSignerService["executeFundingTx"]>>>()
    );

    async function seedTrial(email: string, user: Pick<UserInput, "createdAt" | "accountStatus"> = {}) {
      return await seedUserWithWallet({ user: { email, ...user }, isTrialing: true, activatedAt: new Date() });
    }

    async function runDomainBlock(userId: string) {
      const singletonKey = blockEmailDomainOfTerminatedAccountKeyFor(userId);

      await enqueue(new BlockEmailDomainOfTerminatedAccount({ userId }), { singletonKey });
      await startWorkers();
      await expectJobCompleted(BlockEmailDomainOfTerminatedAccount[JOB_NAME], { singletonKey });
    }

    return {
      domain,
      seedTrial,
      runDomainBlock,
      findDomain: () => blockedEmailDomainRepository.findByDomain(domain),
      findWallet: (walletId: number) => userWalletRepository.findById(walletId),
      findSiblingLocks: (walletId: number) => findJobRows(LockBlockedDomainWallet[JOB_NAME], { singletonKey: lockBlockedDomainWalletKeyFor(walletId) })
    };
  }
});
