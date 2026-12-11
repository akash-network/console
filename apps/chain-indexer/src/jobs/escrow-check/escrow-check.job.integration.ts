import { QueryDeploymentsResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta4";
import { QueryLeasesRequest, QueryLeasesResponse } from "@akashnetwork/chain-sdk/private-types/akash.v1beta5";
import { fromHex, toBase64 } from "@cosmjs/encoding";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { Accounts, DeploymentGroups, Deployments, IndexerState, Leases } from "@src/db/schema";
import { ACTIVE_DEPLOYMENTS_PATH, OPEN_LEASES_PATH } from "@src/jobs/escrow-check/escrow-chain-query";
import { EscrowCheckJob } from "@src/jobs/escrow-check/escrow-check.job";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { RpcClientPool } from "@src/rpc/rpc-client-pool.service";

const CHECKPOINT_HEIGHT = 77;
const SEEDED_AT = new Date("2026-12-01T00:00:00Z");

interface ChainDeployment {
  dseq: string;
  funds: string;
}

interface ChainLease {
  dseq: string;
  withdrawn: string;
  balance: string;
}

interface ChainState {
  deployments: ChainDeployment[];
  leases: ChainLease[];
  reclaimingLeases?: ChainLease[];
}

const CHAIN_AS_INDEXED: ChainState = {
  deployments: [
    { dseq: "1", funds: "900.5" },
    { dseq: "2", funds: "500" }
  ],
  leases: [{ dseq: "1", withdrawn: "100", balance: "0.25" }]
};

describe(EscrowCheckJob.name, () => {
  it("passes when every open deployment and lease matches the chain at the sync checkpoint", async () => {
    const { job, rpc, logger } = await setup({ chain: CHAIN_AS_INDEXED });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith({ event: "ESCROW_CHECK_OK", height: CHECKPOINT_HEIGHT, deployments: 2, leases: 1, differences: 0 });
    expect(rpc.abciQuery).toHaveBeenCalledWith(ACTIVE_DEPLOYMENTS_PATH, expect.any(String), CHECKPOINT_HEIGHT);
    expect(rpc.abciQuery).toHaveBeenCalledWith(OPEN_LEASES_PATH, expect.any(String), CHECKPOINT_HEIGHT);
  });

  it("fails and logs both amounts when a deployment's escrow funds differ from the chain's", async () => {
    const { job, logger } = await setup({
      chain: {
        ...CHAIN_AS_INDEXED,
        deployments: [
          { dseq: "1", funds: "900.5" },
          { dseq: "2", funds: "499.75" }
        ]
      }
    });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("Escrow check found 1 difference(s) with the chain at height 77");

    expect(logger.error).toHaveBeenCalledWith({
      event: "ESCROW_CHECK_DIFFERENCE",
      height: CHECKPOINT_HEIGHT,
      kind: "funds_differ",
      owner: "akash1owner",
      dseq: "2",
      chain: "499750000000000000000",
      index: "500000000000000000000"
    });
  });

  it("fails when a lease's payment differs from the chain's", async () => {
    const { job, logger } = await setup({ chain: { ...CHAIN_AS_INDEXED, leases: [{ dseq: "1", withdrawn: "101", balance: "0.25" }] } });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("1 difference(s)");

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "ESCROW_CHECK_DIFFERENCE",
        kind: "payment_differs",
        dseq: "1",
        provider: "akash1provider",
        chain: { withdrawn: "101000000000000000000", balance: "250000000000000000" },
        index: { withdrawn: "100000000000000000000", balance: "250000000000000000" }
      })
    );
  });

  it("fails when the chain still holds open a deployment and a lease the index closed by a message", async () => {
    const { job, logger } = await setup({
      chain: {
        deployments: [...CHAIN_AS_INDEXED.deployments, { dseq: "4", funds: "10" }],
        leases: [...CHAIN_AS_INDEXED.leases, { dseq: "4", withdrawn: "5", balance: "0" }]
      }
    });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("2 difference(s)");

    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ kind: "deployment_open_only_on_chain", dseq: "4" }));
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ kind: "lease_open_only_on_chain", dseq: "4" }));
  });

  it("leaves out a deployment the settlement closed at an overdraw while the chain has not closed it yet", async () => {
    const { job, logger } = await setup({
      chain: {
        deployments: [...CHAIN_AS_INDEXED.deployments, { dseq: "3", funds: "0.4" }],
        leases: [...CHAIN_AS_INDEXED.leases, { dseq: "3", withdrawn: "999", balance: "0" }]
      }
    });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "ESCROW_CHECK_OK", deployments: 2, leases: 1 }));
  });

  it("leaves out a lease created on such a deployment after the overdraw, which both sides hold open", async () => {
    const { job, logger } = await setup({
      chain: {
        deployments: [...CHAIN_AS_INDEXED.deployments, { dseq: "3", funds: "0.4" }],
        leases: [...CHAIN_AS_INDEXED.leases, { dseq: "3", withdrawn: "0", balance: "2" }]
      },
      hasLeaseCreatedAfterOverdraw: true
    });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "ESCROW_CHECK_OK", deployments: 2, leases: 1 }));
  });

  it("matches an open lease with one the chain lists as reclaiming", async () => {
    const { job, logger } = await setup({ chain: { ...CHAIN_AS_INDEXED, leases: [], reclaimingLeases: CHAIN_AS_INDEXED.leases } });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "ESCROW_CHECK_OK", deployments: 2, leases: 1 }));
  });

  it("fails when a reclaiming lease's payment differs from the chain's", async () => {
    const { job, logger } = await setup({
      chain: { ...CHAIN_AS_INDEXED, leases: [], reclaimingLeases: [{ dseq: "1", withdrawn: "100", balance: "0.5" }] }
    });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("Escrow check found 1 difference(s)");
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ kind: "payment_differs", dseq: "1" }));
  });

  it("reads every page of the chain's answer", async () => {
    const { job, rpc, logger } = await setup({ chain: CHAIN_AS_INDEXED, deploymentsPerPage: 1 });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "ESCROW_CHECK_OK" }));
    expect(rpc.abciQuery.mock.calls.filter(([path]) => path === ACTIVE_DEPLOYMENTS_PATH)).toHaveLength(2);
  });

  it("logs at most fifty differences of a run", async () => {
    const strayDeployments = Array.from({ length: 60 }, (_, index) => ({ dseq: String(1_000 + index), funds: "1" }));
    const { job, logger } = await setup({ chain: { ...CHAIN_AS_INDEXED, deployments: [...CHAIN_AS_INDEXED.deployments, ...strayDeployments] } });

    await expect(job.run(new AbortController().signal)).rejects.toThrow("60 difference(s)");

    expect(logger.error).toHaveBeenCalledTimes(50);
  });

  it("skips the check while the index has no sync checkpoint", async () => {
    const { job, db, rpc, logger } = await setup({ chain: CHAIN_AS_INDEXED });
    await db.delete(IndexerState);

    await job.run(new AbortController().signal);

    expect(logger.warn).toHaveBeenCalledWith({ event: "ESCROW_CHECK_SKIPPED", reason: "no-checkpoint" });
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  it("skips the check while a replay rebuilds the deployments", async () => {
    const { job, db, rpc, logger } = await setup({ chain: { deployments: [], leases: [] } });
    await db.insert(IndexerState).values({ stream: "replay:akash", lastHeight: 10, updatedAt: SEEDED_AT });

    await job.run(new AbortController().signal);

    expect(logger.warn).toHaveBeenCalledWith({ event: "ESCROW_CHECK_SKIPPED", reason: "under-replay" });
    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  it("checks while a replay rebuilds another module", async () => {
    const { job, db, logger } = await setup({ chain: CHAIN_AS_INDEXED });
    await db.insert(IndexerState).values({ stream: "replay:staking", lastHeight: 10, updatedAt: SEEDED_AT });

    await job.run(new AbortController().signal);

    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "ESCROW_CHECK_OK" }));
  });

  it("stops before asking the chain once the run is aborted", async () => {
    const { job, rpc } = await setup({ chain: CHAIN_AS_INDEXED });
    const controller = new AbortController();
    controller.abort(new Error("job timed out"));

    await expect(job.run(controller.signal)).rejects.toThrow("job timed out");

    expect(rpc.abciQuery).not.toHaveBeenCalled();
  });

  async function setup(input: { chain: ChainState; deploymentsPerPage?: number; hasLeaseCreatedAfterOverdraw?: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(IndexerState);
    await db.delete(Leases);
    await db.delete(DeploymentGroups);
    await db.delete(Deployments);
    await db.delete(Accounts);

    await db.insert(IndexerState).values({ stream: "sync", lastHeight: CHECKPOINT_HEIGHT, updatedAt: SEEDED_AT });
    const [owner, provider] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }])
      .returning();
    await seedDeployment(db, { ownerId: owner.id, providerId: provider.id, dseq: "1", balance: "900.5", lease: { withdrawn: "100", balance: "0.25" } });
    await seedDeployment(db, { ownerId: owner.id, providerId: provider.id, dseq: "2", balance: "500" });
    await seedDeployment(db, {
      ownerId: owner.id,
      providerId: provider.id,
      dseq: "3",
      balance: "0",
      closed: "overdrawn",
      lease: { withdrawn: "999", balance: "0", closedBySettlement: true },
      hasLeaseCreatedAfterClose: input.hasLeaseCreatedAfterOverdraw
    });
    await seedDeployment(db, {
      ownerId: owner.id,
      providerId: provider.id,
      dseq: "4",
      balance: "0",
      closed: "close_message",
      lease: { withdrawn: "5", balance: "0" }
    });

    const rpc = mock<RpcClientPool>();
    const deploymentPages = pagesOf(input.chain.deployments, input.deploymentsPerPage ?? input.chain.deployments.length);
    let deploymentPagesServed = 0;
    const leasesByState: Record<string, ChainLease[]> = { active: input.chain.leases, reclaiming: input.chain.reclaimingLeases ?? [] };
    rpc.abciQuery.mockImplementation(async (path, data) => {
      if (path === OPEN_LEASES_PATH) return answer(leasesResponse(leasesByState[QueryLeasesRequest.decode(fromHex(data)).filters?.state ?? ""]));

      const isLastPage = deploymentPagesServed >= deploymentPages.length - 1;
      return answer(deploymentsResponse(deploymentPages[deploymentPagesServed++] ?? [], isLastPage ? undefined : new Uint8Array([deploymentPagesServed])));
    });
    const logger = mock<LoggerService>();

    return { job: new EscrowCheckJob(db, rpc, logger), db, rpc, logger };
  }

  async function seedDeployment(
    db: ChainDatabase,
    input: {
      ownerId: number;
      providerId: number;
      dseq: string;
      balance: string;
      closed?: "overdrawn" | "close_message";
      lease?: { withdrawn: string; balance: string; closedBySettlement?: boolean };
      hasLeaseCreatedAfterClose?: boolean;
    }
  ) {
    const closedHeight = input.closed ? 50 : null;
    const closedAt = input.closed ? SEEDED_AT : null;
    const noResources = { cpuUnits: 0, gpuUnits: 0, memoryBytes: 0, ephemeralStorageBytes: 0, persistentStorageBytes: 0 };
    const [deployment] = await db
      .insert(Deployments)
      .values({
        ownerAccountId: input.ownerId,
        dseq: input.dseq,
        denom: "uact",
        deposit: "1000",
        balance: input.balance,
        withdrawnAmount: "0",
        lastProcessedHeight: 60,
        createdHeight: 10,
        createdAt: SEEDED_AT,
        closedHeight,
        closedAt,
        closeReason: input.closed ?? null,
        ...noResources
      })
      .returning();
    if (!input.lease) return;

    const [group] = await db.insert(DeploymentGroups).values({ deploymentId: deployment.id, gseq: 1 }).returning();
    const lease = {
      deploymentId: deployment.id,
      deploymentGroupId: group.id,
      gseq: 1,
      oseq: 1,
      providerAccountId: input.providerId,
      price: "10",
      denom: "uact",
      balance: input.lease.balance,
      withdrawnAmount: input.lease.withdrawn,
      predictedClosedHeight: "1000",
      createdHeight: 20,
      createdAt: SEEDED_AT,
      closedHeight,
      closedAt,
      closedBySettlement: input.lease.closedBySettlement ?? false,
      ...noResources
    };
    await db.insert(Leases).values(lease);
    if (!input.hasLeaseCreatedAfterClose) return;

    await db
      .insert(Leases)
      .values({ ...lease, oseq: 2, balance: "2", withdrawnAmount: "0", createdHeight: 51, closedHeight: null, closedAt: null, closedBySettlement: false });
  }

  function pagesOf<T>(items: T[], perPage: number): T[][] {
    const pages: T[][] = [];
    for (let start = 0; start < items.length; start += perPage) {
      pages.push(items.slice(start, start + perPage));
    }
    return pages;
  }

  function answer(bytes: Uint8Array) {
    return { code: 0, log: "", value: toBase64(bytes) };
  }

  function deploymentsResponse(deployments: ChainDeployment[], nextKey?: Uint8Array) {
    return QueryDeploymentsResponse.encode(
      QueryDeploymentsResponse.fromPartial({
        deployments: deployments.map(({ dseq, funds }) => ({
          deployment: { id: { owner: "akash1owner", dseq: BigInt(dseq) } },
          escrowAccount: { state: { funds: [{ denom: "uact", amount: funds }] } }
        })),
        pagination: nextKey ? { nextKey, total: 0n } : undefined
      })
    ).finish();
  }

  function leasesResponse(leases: ChainLease[]) {
    return QueryLeasesResponse.encode(
      QueryLeasesResponse.fromPartial({
        leases: leases.map(({ dseq, withdrawn, balance }) => ({
          lease: { id: { owner: "akash1owner", dseq: BigInt(dseq), gseq: 1, oseq: 1, bseq: 0, provider: "akash1provider" } },
          escrowPayment: { state: { withdrawn: { denom: "uact", amount: withdrawn }, balance: { denom: "uact", amount: balance } } }
        }))
      })
    ).finish();
  }
});
