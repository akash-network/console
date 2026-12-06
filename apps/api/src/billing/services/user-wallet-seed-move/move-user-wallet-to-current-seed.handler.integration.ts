import { AuthzHttpService, DeploymentHttpService, type DeploymentInfo, type FeeAllowance } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { eq, sql } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { FundingWalletRepository } from "@src/billing/repositories/funding-wallet/funding-wallet.repository";
import { BalancesService } from "@src/billing/services/balances/balances.service";
import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { FundingWalletRegistryService } from "@src/billing/services/funding-wallet-registry/funding-wallet-registry.service";
import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { ManagedUserWalletService } from "@src/billing/services/managed-user-wallet/managed-user-wallet.service";
import { ReconcileDeploymentAllowanceHandler } from "@src/billing/services/reconcile-deployment-allowance/reconcile-deployment-allowance.handler";
import { type AllowanceCheck, ReconcileDeploymentAllowance } from "@src/billing/services/reconcile-deployment-allowance/reconcile-deployment-allowance.job";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { UserWalletSeedMoveQueueService } from "@src/billing/services/user-wallet-seed-move-queue/user-wallet-seed-move-queue.service";
import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { MoveUserWalletToCurrentSeedHandler } from "./move-user-wallet-to-current-seed.handler";
import { MoveUserWalletToCurrentSeed } from "./move-user-wallet-to-current-seed.job";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteQueuedJobs, expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const MOVE = MoveUserWalletToCurrentSeed[JOB_NAME];
const CHECK = ReconcileDeploymentAllowance[JOB_NAME];
const FEE_EXPIRATION = new Date("2030-01-01T00:00:00.000Z");
const OLD_SEED_VERSION = "v1";

const jobWorkers = useJobWorkers(() => [container.resolve(MoveUserWalletToCurrentSeedHandler), container.resolve(ReconcileDeploymentAllowanceHandler)]);

describe(MoveUserWalletToCurrentSeedHandler.name, () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteQueuedJobs(MOVE);
    await deleteQueuedJobs(CHECK);
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    await db.delete(resolveTable("UserWalletSeedMoves"));
    await db.delete(resolveTable("FundingWallets"));
  });

  it("moves a wallet's balance and fee allowance to its address from the current seed, run the way a worker runs it", async () => {
    const { chain, wallet, granter, toAddress, currentSeedVersion, network, runMove, findWallet, findMove } = await setup({
      deposit: 5_000_000,
      fees: 700_000
    });

    await runMove();

    expect(chain.hasDepositGrantOf(wallet.address)).toBe(false);
    expect(chain.feesOf(wallet.address)).toBeUndefined();
    expect(chain.depositOf(toAddress)).toBe(5_000_000);
    expect(chain.feesOf(toAddress)).toEqual({ limit: 700_000, expiration: FEE_EXPIRATION });
    await expect(findWallet()).resolves.toMatchObject({ address: toAddress, seedVersion: currentSeedVersion, seedMoveHeldSince: null });
    await expect(findMove()).resolves.toMatchObject({
      status: "completed",
      network,
      granterAddress: granter,
      fromAddress: wallet.address,
      fromSeedVersion: OLD_SEED_VERSION,
      toAddress,
      toSeedVersion: currentSeedVersion,
      readLimit: 5_000_000,
      readHeight: chain.readHeight,
      feeLimit: 700_000,
      revokeTxHash: chain.revokeHashes[0],
      failure: null,
      claimedUntil: null
    });
  });

  it("moves a wallet an operator queued by its address, once what was signed before the hold has landed", async () => {
    const { chain, wallet, toAddress, network, findWallet, holdSince } = await setup({ deposit: 5_000_000, heldSince: null });
    const { jobQueue, startWorkers } = await jobWorkers();
    const singletonKey = `${network}.${wallet.id}`;

    const queued = await container.resolve(UserWalletSeedMoveQueueService).queue(wallet.address);

    await expect(findWallet()).resolves.toMatchObject({ address: wallet.address, seedMoveHeldSince: queued.heldSince });
    expect(await findJobRows(MOVE, { singletonKey, state: "created" })).toHaveLength(1);

    await holdSince(sql`now() - interval '1 hour'`);
    await jobQueue.prioritizeWaitingBy({ name: MOVE, singletonKey, priority: 0 });
    await startWorkers();
    await expectJobCompleted(MOVE, { singletonKey });

    expect(chain.depositOf(toAddress)).toBe(5_000_000);
    await expect(findWallet()).resolves.toMatchObject({ address: toAddress, seedMoveHeldSince: null });
  });

  it("queues a check that replays the old address's grant up to its revoke, and one for the credit that repeats it if it never lands", async () => {
    const { chain, wallet, granter, toAddress, handle } = await setup({ deposit: 5_000_000 });

    await handle();

    const checks = await findJobRows<AllowanceCheck>(CHECK, { state: "created" });
    expect(checks.map(check => check.data)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          wallet: { id: wallet.id, address: toAddress },
          write: expect.objectContaining({
            txHash: chain.revokeHashes[0],
            readHeight: chain.readHeight,
            readLimit: 5_000_000,
            granter,
            grantee: wallet.address
          }),
          adjustment: 0
        }),
        expect.objectContaining({
          wallet: { id: wallet.id, address: toAddress },
          write: expect.objectContaining({ txHash: chain.grantHashes[0], readLimit: 0, granter }),
          adjustment: 5_000_000
        })
      ])
    );
    expect(checks).toHaveLength(2);
  });

  it("leaves a wallet with a running deployment on its address, with its grants, and ends its hold", async () => {
    const { chain, wallet, handle, findWallet, findMove } = await setup({ deposit: 5_000_000, activeDeployments: 1 });

    await handle();

    expect(chain.depositOf(wallet.address)).toBe(5_000_000);
    expect(chain.revokeHashes).toEqual([]);
    await expect(findWallet()).resolves.toMatchObject({ address: wallet.address, seedVersion: OLD_SEED_VERSION, seedMoveHeldSince: null });
    await expect(findMove()).resolves.toBeUndefined();
  });

  it("leaves every wallet where it is while a funding wallet is draining", async () => {
    const { chain, wallet, network, handle, findWallet, findMove } = await setup({ deposit: 5_000_000 });
    await container.resolve(FundingWalletRepository).create({ network, address: createAkashAddress(), status: "draining" });

    await handle();

    expect(chain.depositOf(wallet.address)).toBe(5_000_000);
    await expect(findWallet()).resolves.toMatchObject({ address: wallet.address, seedMoveHeldSince: null });
    await expect(findMove()).resolves.toBeUndefined();
  });

  it("moves nothing and keeps the wallet held while something signed before the hold can still land", async () => {
    const { chain, wallet, handle, findWallet, findMove } = await setup({ deposit: 5_000_000, heldSince: null });

    await expect(handle()).rejects.toMatchObject({ status: 503 });

    expect(chain.depositOf(wallet.address)).toBe(5_000_000);
    await expect(findWallet()).resolves.toMatchObject({ address: wallet.address, seedMoveHeldSince: expect.any(Date) });
    await expect(findMove()).resolves.toBeUndefined();
  });

  it("credits once when the first credit is refused and the move runs again", async () => {
    const { chain, toAddress, handle, findMove, findWallet, grantDeposit } = await setup({ deposit: 5_000_000 });
    grantDeposit.mockResolvedValueOnce({ code: 5, hash: chain.nextHash(), rawLog: "refused" });

    await expect(handle()).rejects.toMatchObject({ status: 502 });
    await expect(findMove()).resolves.toMatchObject({ status: "revoked" });
    await expect(findWallet()).resolves.toMatchObject({ address: toAddress, seedMoveHeldSince: null });
    expect(chain.depositOf(toAddress)).toBe(0);

    await handle();
    await handle();

    expect(chain.depositOf(toAddress)).toBe(5_000_000);
    expect(chain.grantHashes).toHaveLength(1);
    await expect(findMove()).resolves.toMatchObject({ status: "completed" });
  });

  it("leaves a wallet already on the current seed alone", async () => {
    const { chain, wallet, currentSeedVersion, handle, findWallet, findMove } = await setup({ deposit: 5_000_000, isOnCurrentSeed: true });

    await handle();

    expect(chain.depositOf(wallet.address)).toBe(5_000_000);
    await expect(findWallet()).resolves.toMatchObject({ address: wallet.address, seedVersion: currentSeedVersion, seedMoveHeldSince: null });
    await expect(findMove()).resolves.toBeUndefined();
  });

  async function setup(input: { deposit?: number; fees?: number; activeDeployments?: number; heldSince?: null; isOnCurrentSeed?: boolean } = {}) {
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const userWallets = resolveTable("UserWallets");
    const moves = resolveTable("UserWalletSeedMoves");
    const network = container.resolve(CoreConfigService).get("NETWORK");
    const currentSeedVersion = container.resolve(BillingConfigService).get("DERIVATION_SEED_VERSION");
    const { wallet: seeded } = await seedUserWithWallet({ seedVersion: input.isOnCurrentSeed ? currentSeedVersion : OLD_SEED_VERSION });
    const wallet = { id: seeded.id, address: seeded.address! };
    const granter = createAkashAddress();
    const toAddress = createAkashAddress();
    const holdSince = async (since: ReturnType<typeof sql> | null) => {
      await db.update(userWallets).set({ seedMoveHeldSince: since }).where(eq(userWallets.id, wallet.id));
    };
    if (input.heldSince !== null) await holdSince(sql`now() - interval '1 hour'`);

    const deposits = new Map<string, number>(input.deposit ? [[wallet.address, input.deposit]] : []);
    const fees = new Map<string, { limit: number; expiration?: Date }>(input.fees ? [[wallet.address, { limit: input.fees, expiration: FEE_EXPIRATION }]] : []);
    const chain = {
      readHeight: faker.number.int({ min: 50_000_000, max: 2_000_000_000 }),
      revokeHashes: [] as string[],
      grantHashes: [] as string[],
      nextHash: () => faker.string.hexadecimal({ length: 64, prefix: "" }).toUpperCase(),
      depositOf: (grantee: string) => deposits.get(grantee) ?? 0,
      hasDepositGrantOf: (grantee: string) => deposits.has(grantee),
      feesOf: (grantee: string) => fees.get(grantee)
    };
    const authz = container.resolve(AuthzHttpService);
    const managedUserWalletService = container.resolve(ManagedUserWalletService);

    vi.spyOn(container.resolve(FundingWalletRegistryService), "getGranterAddressByWalletId").mockResolvedValue(granter);
    vi.spyOn(container.resolve(TxManagerService), "getDerivedWalletAddress").mockResolvedValue(toAddress);
    vi.spyOn(container.resolve(DeploymentHttpService), "findAll").mockResolvedValue(
      mock<Awaited<ReturnType<DeploymentHttpService["findAll"]>>>({
        deployments: Array.from({ length: input.activeDeployments ?? 0 }, () => mock<DeploymentInfo>())
      })
    );
    vi.spyOn(container.resolve(BalancesService), "retrieveDeploymentLimitAtLatestHeight").mockImplementation(async ({ address }) => ({
      limit: chain.depositOf(address!),
      height: chain.readHeight,
      granter
    }));
    vi.spyOn(authz, "hasDepositDeploymentGrant").mockImplementation(async (_granter, grantee) => deposits.has(grantee));
    vi.spyOn(authz, "hasFeeAllowance").mockImplementation(async (_granter, grantee) => fees.has(grantee));
    vi.spyOn(authz, "getFeeAllowanceForGranterAndGrantee").mockImplementation(async (feeGranter, grantee) => {
      const allowance = fees.get(grantee);
      const feeAllowance: FeeAllowance | undefined = allowance && {
        granter: feeGranter,
        grantee,
        allowance: {
          "@type": "/cosmos.feegrant.v1beta1.BasicAllowance",
          spend_limit: [{ denom: "uakt", amount: String(allowance.limit) }],
          expiration: allowance.expiration?.toISOString() ?? ""
        }
      };

      return feeAllowance;
    });
    vi.spyOn(container.resolve(ManagedSignerService), "executeFundingTx").mockImplementation(async messages => {
      for (const { typeUrl, value } of messages) {
        const { grantee } = value as { grantee: string };
        if (typeUrl.endsWith("MsgRevokeAllowance")) fees.delete(grantee);
        else deposits.delete(grantee);
      }
      chain.revokeHashes.push(chain.nextHash());

      return { code: 0, hash: chain.revokeHashes.at(-1)!, rawLog: "" };
    });
    vi.spyOn(managedUserWalletService, "authorizeSpending").mockImplementation(async (_signer, options) => {
      fees.set(options.address, { limit: options.limits.fees, expiration: options.expiration });
    });
    const grantDeposit = vi.spyOn(managedUserWalletService, "authorizeDeploymentSpendingOnly").mockImplementation(async (_signer, { address, limit }) => {
      deposits.set(address, limit);
      chain.grantHashes.push(chain.nextHash());

      return { code: 0, hash: chain.grantHashes.at(-1)!, rawLog: "" };
    });

    const handle = () => container.resolve(MoveUserWalletToCurrentSeedHandler).handle({ userWalletId: wallet.id, version: 1 });

    const runMove = async () => {
      const { enqueue, startWorkers } = await jobWorkers();
      const singletonKey = `${network}.${wallet.id}`;
      await enqueue(new MoveUserWalletToCurrentSeed({ userWalletId: wallet.id }), { singletonKey });
      await startWorkers();
      await expectJobCompleted(MOVE, { singletonKey });
    };

    const findWallet = async () => (await db.select().from(userWallets).where(eq(userWallets.id, wallet.id)))[0];
    const findMove = async () => (await db.select().from(moves).where(eq(moves.userWalletId, wallet.id)))[0];

    return { chain, wallet, granter, toAddress, currentSeedVersion, network, handle, runMove, findWallet, findMove, grantDeposit, holdSince };
  }
});
