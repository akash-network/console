import { eq } from "drizzle-orm";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { MoveUserWalletToCurrentSeedHandler } from "@src/billing/services/user-wallet-seed-move/move-user-wallet-to-current-seed.handler";
import { MoveUserWalletToCurrentSeed } from "@src/billing/services/user-wallet-seed-move/move-user-wallet-to-current-seed.job";
import { type ApiPgDatabase, JOB_NAME, JobQueueService, POSTGRES_DB, resolveTable } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { UserWalletSeedMoveQueueService } from "./user-wallet-seed-move-queue.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { deleteQueuedJobs, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const MOVE = MoveUserWalletToCurrentSeed[JOB_NAME];

const jobWorkers = useJobWorkers(() => [container.resolve(MoveUserWalletToCurrentSeedHandler)]);

describe(UserWalletSeedMoveQueueService.name, () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await deleteQueuedJobs(MOVE);
  });

  it("holds the wallet and queues its move for when the signer's timeout and a minute more have passed since", async () => {
    const { service, wallet, singletonKey, findWallet } = await setup();
    const signerTimeoutMs = container.resolve(BillingConfigService).get("TX_SIGNER_REQUEST_TIMEOUT_MS");

    const queued = await service.queue(wallet.address);

    expect(queued).toEqual({
      userWalletId: wallet.id,
      heldSince: expect.any(Date),
      startsAfter: new Date(queued.heldSince.getTime() + signerTimeoutMs + 60_000)
    });
    await expect(findWallet()).resolves.toMatchObject({ seedMoveHeldSince: queued.heldSince });
    const jobs = await findJobRows<{ userWalletId: number }>(MOVE, { singletonKey, state: "created" });
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toMatchObject({ userWalletId: wallet.id });
    expect(new Date(jobs[0].start_after).getTime()).toBe(queued.startsAfter.getTime());
  });

  it("holds nothing and queues nothing for an address no wallet has", async () => {
    const { service } = await setup();
    const address = createAkashAddress();

    await expect(service.queue(address)).rejects.toMatchObject({ status: 404, message: "No user wallet has this address", address });

    expect(await findJobRows(MOVE, { state: "created" })).toEqual([]);
  });

  it("leaves the wallet unheld when its move could not be queued", async () => {
    const { service, wallet, findWallet } = await setup();
    vi.spyOn(container.resolve(JobQueueService), "enqueue").mockRejectedValue(new Error("queue unavailable"));

    await expect(service.queue(wallet.address)).rejects.toThrow("queue unavailable");

    await expect(findWallet()).resolves.toMatchObject({ seedMoveHeldSince: null });
  });

  async function setup() {
    await jobWorkers();
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const userWallets = resolveTable("UserWallets");
    const { wallet: seeded } = await seedUserWithWallet();
    const wallet = { id: seeded.id, address: seeded.address! };
    const singletonKey = `${container.resolve(CoreConfigService).get("NETWORK")}.${wallet.id}`;
    const findWallet = async () => (await db.select().from(userWallets).where(eq(userWallets.id, wallet.id)))[0];

    return { service: container.resolve(UserWalletSeedMoveQueueService), wallet, singletonKey, findWallet };
  }
});
