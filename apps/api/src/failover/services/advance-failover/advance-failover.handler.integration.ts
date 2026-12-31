import "@src/app/providers/jobs.provider";

import { BidHttpService, type DeploymentInfo, LeaseHttpService } from "@akashnetwork/http-sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { subSeconds } from "date-fns";
import { eq } from "drizzle-orm";
import * as fs from "node:fs";
import * as path from "node:path";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { ManagedSignerService } from "@src/billing/services/managed-signer/managed-signer.service";
import { type ApiPgDatabase, JOB_NAME, POSTGRES_DB, resolveTable } from "@src/core";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { FailoverDnsService } from "@src/failover/services/failover-dns/failover-dns.service";
import { FailoverStarterService } from "@src/failover/services/failover-starter/failover-starter.service";
import { UpdateFailoverDnsHandler } from "@src/failover/services/update-failover-dns/update-failover-dns.handler";
import { UpdateFailoverDns, updateFailoverDnsOptionsFor } from "@src/failover/services/update-failover-dns/update-failover-dns.job";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { NotificationHandler, NotificationJob } from "@src/notifications/services/notification-handler/notification.handler";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { AdvanceFailoverHandler } from "./advance-failover.handler";
import { AdvanceFailover, advanceFailoverKeyFor } from "./advance-failover.job";

import { createProvider } from "@test/seeders";
import { createBid } from "@test/seeders/bid.seeder";
import { seedDeploymentFailover } from "@test/seeders/db/deployment-failover.seeder";
import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedOrganizationWallet, seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { expectJobCompleted, findJobRows, useJobWorkers } from "@test/services/job-queue-harness";

const HELLO_WORLD_SDL = fs.readFileSync(path.resolve(__dirname, "../../../../test/mocks/hello-world-sdl.yml"), "utf8");

const jobWorkers = useJobWorkers(() => [
  container.resolve(AdvanceFailoverHandler),
  container.resolve(UpdateFailoverDnsHandler),
  container.resolve(NotificationHandler)
]);

describe(AdvanceFailoverHandler.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([{ inTeam: false }, { inTeam: true }])(
    "leases the provider that suits and sends it the stored definition, run the way a worker runs it (in a team: $inTeam)",
    async ({ inTeam }) => {
      const { run, readFailover, signedMessages, sendManifest, bid, dnsKey } = await setup({ inTeam, bidsRequestedAt: subSeconds(new Date(), 60) });

      await run();

      const { provider, oseq } = bid.bid.id;
      expect(await readFailover()).toMatchObject({ status: "moved", toProvider: provider, toOseq: oseq, toPrice: bid.bid.price, finishedAt: expect.any(Date) });
      expect(await findJobRows(UpdateFailoverDns[JOB_NAME], { singletonKey: dnsKey })).toHaveLength(1);
      expect(signedMessages).toEqual([expect.objectContaining({ typeUrl: "/akash.market.v1beta5.MsgCreateLease" })]);
      expect(sendManifest).toHaveBeenCalledWith(expect.objectContaining({ manifest: expect.stringContaining('"name":"web"') }));
    }
  );

  it("puts a paused placement up for bids and queues the next step for when bids are in", async () => {
    const { run, readFailover, signedMessages, singletonKey } = await setup({ group: "paused" });

    await run();

    expect(signedMessages).toEqual([expect.objectContaining({ typeUrl: "/akash.deployment.v1beta4.MsgStartGroup" })]);
    expect(await readFailover()).toMatchObject({ status: "moving", bidsRequestedAt: expect.any(Date) });
    const [next] = await findJobRows(AdvanceFailover[JOB_NAME], { singletonKey, state: "created" });
    expect(new Date(next.start_after).getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(next.retry_limit).toBe(5);
  });

  it("signs nothing for a deployment whose failover was turned off in the meantime, and tells its owner it has no provider", async () => {
    const { run, readFailover, readNotices, signedMessages, singletonKey } = await setup({ group: "paused", failoverEnabled: false });

    await run();

    expect(await readFailover()).toMatchObject({ status: "cancelled", outcome: "turned_off" });
    expect(signedMessages).toEqual([]);
    expect(await readNotices()).toEqual(["stopped"]);
    expect(await findJobRows(AdvanceFailover[JOB_NAME], { singletonKey, state: "created" })).toEqual([]);
  });

  async function setup(input: { inTeam?: boolean; group?: string; failoverEnabled?: boolean; bidsRequestedAt?: Date }) {
    const { startWorkers } = await jobWorkers();
    const { walletId, organizationId, userId, owner } = input.inTeam ? await seedTeam() : await seedPerson();
    const dseq = createDseq();
    await seedDeploymentSetting({
      userId,
      organizationId,
      dseq,
      sdl: HELLO_WORLD_SDL,
      manifestVersion: "AAAA",
      failoverEnabled: input.failoverEnabled ?? true
    });
    const [oldProvider, newProvider] = await Promise.all([createProvider(), createProvider()]);
    const failover = await seedDeploymentFailover({
      walletId,
      organizationId,
      userId,
      owner,
      dseq,
      fromProvider: oldProvider.owner,
      fromPrice: { denom: "uact", amount: "10" },
      bidsRequestedAt: input.bidsRequestedAt
    });
    const bid = createBid({ owner, dseq, gseq: 1, oseq: 2, provider: newProvider.owner });
    bid.bid.price = { denom: "uact", amount: "9" };

    const signedMessages: EncodeObject[] = [];
    const signerService = container.resolve(ManagedSignerService);
    vi.spyOn(signerService, "assertCanBroadcastByUserWallet").mockResolvedValue(undefined);
    vi.spyOn(signerService, "executeDecodedTxByUserWallet").mockImplementation(async (_wallet, messages) => {
      signedMessages.push(...messages);
      return { code: 0, hash: "ABCDEF", transactionHash: "ABCDEF", rawLog: "" };
    });
    vi.spyOn(container.resolve(BidHttpService), "list").mockResolvedValue([bid]);
    vi.spyOn(container.resolve(LeaseHttpService), "list").mockResolvedValue({ leases: [], pagination: { next_key: null, total: "0" } });
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabledForSubject").mockReturnValue(true);
    vi.spyOn(container.resolve(DeploymentReaderService), "findConfirmedOnChain").mockResolvedValue({
      deployment: mock<DeploymentInfo>({
        deployment: { hash: "AAAA", state: "active" },
        groups: [{ id: { owner, dseq, gseq: 1 }, state: input.group ?? "open" }] as DeploymentInfo["groups"]
      }),
      leases: []
    });
    const providerService = container.resolve(ProviderService);
    vi.spyOn(providerService, "assertReachable").mockResolvedValue(undefined);
    vi.spyOn(providerService, "toProviderAuth").mockResolvedValue({ type: "jwt", token: "jwt-token" });
    const sendManifest = vi.spyOn(providerService, "sendManifest").mockResolvedValue(true);
    vi.spyOn(container.resolve(FailoverDnsService), "advance").mockResolvedValue(undefined);
    vi.spyOn(container.resolve(NotificationService), "createNotification").mockResolvedValue(undefined);
    const singletonKey = advanceFailoverKeyFor({ owner, dseq, gseq: 1 });

    return {
      bid,
      signedMessages,
      sendManifest,
      singletonKey,
      dnsKey: updateFailoverDnsOptionsFor(failover.id).singletonKey,
      run: async () => {
        await container.resolve(FailoverStarterService).enqueueStep(failover);
        await startWorkers();
        await expectJobCompleted(AdvanceFailover[JOB_NAME], { singletonKey, state: "completed" });
      },
      readNotices: async () => {
        const notificationKey = `notification.deploymentFailover.${failover.id}.${userId}`;
        await expectJobCompleted(NotificationJob[JOB_NAME], { singletonKey: notificationKey, state: "completed" });
        const jobs = await findJobRows<{ vars: { notice: string } }>(NotificationJob[JOB_NAME], { singletonKey: notificationKey });
        return jobs.map(({ data }) => data.vars.notice);
      },
      readFailover: async () => {
        const table = resolveTable("DeploymentFailovers");
        const [row] = await container.resolve<ApiPgDatabase>(POSTGRES_DB).select().from(table).where(eq(table.id, failover.id));
        return row;
      }
    };
  }

  async function seedPerson() {
    const { wallet, user, address } = await seedUserWithWallet();
    return { walletId: wallet.id, organizationId: wallet.organizationId!, userId: user.id, owner: address };
  }

  async function seedTeam() {
    const { organization, user } = await seedOrganizationWithOwner();
    const wallet = await seedOrganizationWallet({ organizationId: organization.id, activatedAt: new Date() });
    return { walletId: wallet.id, organizationId: organization.id, userId: user.id, owner: wallet.address };
  }
});
