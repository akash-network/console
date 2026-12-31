import "@src/app/providers/jobs.provider";

import type { DeploymentInfo } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import nock from "nock";
import { container } from "tsyringe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { CloudflareConnectionRepository } from "@src/cloudflare/repositories/cloudflare-connection/cloudflare-connection.repository";
import { cloudflareTokenBindingOf } from "@src/cloudflare/services/cloudflare-connection/cloudflare-connection.service";
import { JOB_NAME } from "@src/core";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { DeploymentReaderService } from "@src/deployment/services/deployment-reader/deployment-reader.service";
import { ingressLabelOf } from "@src/failover/lib/ingress-label/ingress-label";
import { DeploymentFailoverRepository } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { NotificationService } from "@src/notifications/services/notification/notification.service";
import { NotificationHandler, NotificationJob } from "@src/notifications/services/notification-handler/notification.handler";
import { ProviderService } from "@src/provider/services/provider/provider.service";
import { SecretCipherService } from "@src/secret/services/secret-cipher/secret-cipher.service";
import { UpdateFailoverDnsHandler } from "./update-failover-dns.handler";
import { UpdateFailoverDns, updateFailoverDnsOptionsFor } from "./update-failover-dns.job";

import { registerFakeSdlSecretsKms, warmSealingKeyAsBootWould } from "@test/mocks/sdl-secrets-kms.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedDeploymentFailover } from "@test/seeders/db/deployment-failover.seeder";
import { createDseq, seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { createLeaseStatus } from "@test/seeders/lease-status.seeder";
import { expectJobCompleted, findJobRows, runAsUser, useJobWorkers } from "@test/services/job-queue-harness";

const CLOUDFLARE_URL = "https://api.cloudflare.com";
const DOMAIN = "app.example.com";

registerFakeSdlSecretsKms();

const jobWorkers = useJobWorkers(() => [container.resolve(UpdateFailoverDnsHandler), container.resolve(NotificationHandler)]);

describe(UpdateFailoverDnsHandler.name, () => {
  beforeAll(warmSealingKeyAsBootWould);

  afterEach(() => {
    nock.cleanAll();
    vi.restoreAllMocks();
  });

  it("points the customer's record at the new provider with the stored token, run the way a worker runs it", async () => {
    const { run, readDnsChanges, interceptRecord, oldHost, newHost, singletonKey, token, createNotification, notificationSent, userId, toProviderAuth } =
      await setup();
    const update = interceptRecord(oldHost);

    await run();

    expect(toProviderAuth).toHaveBeenCalledWith(expect.anything(), ["status"]);
    expect(update.isDone()).toBe(true);
    expect(await readDnsChanges()).toEqual([{ domain: DOMAIN, service: "web", toHost: newHost, state: "updated" }]);
    const [job] = await findJobRows(UpdateFailoverDns[JOB_NAME], { singletonKey });
    expect(JSON.stringify(job)).not.toContain(token);
    await notificationSent();
    expect(createNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        user: expect.objectContaining({ id: userId }),
        payload: expect.objectContaining({ description: expect.stringContaining(`We pointed <strong>${DOMAIN}</strong> at the new provider`) })
      })
    );
  });

  it("leaves a record the customer pointed elsewhere as it is and says so", async () => {
    const { run, readDnsChanges, interceptRecord, newHost, notificationSent } = await setup();
    const update = interceptRecord("shop.example.net");

    await run();
    await notificationSent();

    expect(update.isDone()).toBe(false);
    expect(await readDnsChanges()).toEqual([{ domain: DOMAIN, service: "web", toHost: newHost, state: "manual", reason: "points_elsewhere" }]);
  });

  it("queues another try while the app isn't up yet", async () => {
    const { run, readDnsChanges, singletonKey } = await setup({ available: 0 });

    await run();

    expect(await readDnsChanges()).toEqual([{ domain: DOMAIN, service: "web", toHost: null, state: "pending" }]);
    const [next] = await findJobRows(UpdateFailoverDns[JOB_NAME], { singletonKey, state: "created" });
    expect(new Date(next.start_after).getTime()).toBeGreaterThan(Date.now() + 10_000);
  });

  it("gives up the domain without touching Cloudflare once the new provider has lost the lease", async () => {
    const { run, readDnsChanges, interceptRecord, oldHost } = await setup({ leaseState: "closed" });
    const update = interceptRecord(oldHost);

    await run();

    expect(update.isDone()).toBe(false);
    expect(await readDnsChanges()).toEqual([{ domain: DOMAIN, service: "web", toHost: null, state: "manual", reason: "lease_closed" }]);
  });

  async function setup(input: { available?: number; leaseState?: string } = {}) {
    const { enqueue, startWorkers } = await jobWorkers();
    const { wallet, user, address: owner } = await seedUserWithWallet({ user: { email: faker.internet.email() } });
    const organizationId = wallet.organizationId!;
    const dseq = createDseq();
    await seedDeploymentSetting({
      userId: user.id,
      dseq,
      failoverEnabled: true,
      sdl: JSON.stringify({ services: { web: { image: "nginx", expose: [{ port: 80, accept: [DOMAIN] }] } } })
    });
    const [fromProvider, toProvider] = [createAkashAddress(), createAkashAddress()];
    const failover = await seedDeploymentFailover({
      walletId: wallet.id,
      organizationId,
      userId: user.id,
      owner,
      dseq,
      status: "moved",
      fromProvider,
      toProvider,
      toOseq: 2,
      finishedAt: new Date()
    });
    const token = `cfut_${faker.string.alphanumeric(48)}`;
    const zoneId = faker.string.hexadecimal({ length: 32, casing: "lower", prefix: "" });
    await runAsUser(user, async () => {
      const sealedToken = await container.resolve(SecretCipherService).encrypt({ organizationId }, token, cloudflareTokenBindingOf(organizationId));
      const connection = { organizationId, connectedByUserId: user.id, sealedToken, zones: [{ id: zoneId, name: "example.com" }], tokenExpiresAt: null };
      await container.resolve(CloudflareConnectionRepository).save(connection);
    });
    const hostOf = (oseq: number, provider: string) => `${ingressLabelOf({ owner, dseq, gseq: 1, oseq, provider }, "web")}.ingress.net`;
    const newHost = hostOf(2, toProvider);

    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabledForSubject").mockReturnValue(true);
    const providerService = container.resolve(ProviderService);
    const toProviderAuth = vi.spyOn(providerService, "toProviderAuth").mockResolvedValue({ type: "jwt", token: "jwt-token" });
    const status = createLeaseStatus("web");
    Object.assign(status.services.web, { available: input.available ?? 1, uris: [DOMAIN, newHost] });
    vi.spyOn(providerService, "getLeaseStatus").mockResolvedValue(status);
    vi.spyOn(container.resolve(DeploymentReaderService), "findConfirmedOnChain").mockResolvedValue({
      deployment: mock<DeploymentInfo>({ deployment: { hash: "aGFzaA==" } }),
      leases: [createLeaseApiResponse({ owner, dseq, gseq: 1, oseq: 2, provider: toProvider, state: input.leaseState ?? "active" }).lease]
    });
    const createNotification = vi.spyOn(container.resolve(NotificationService), "createNotification").mockResolvedValue(undefined);
    const options = updateFailoverDnsOptionsFor(failover.id);

    return {
      toProviderAuth,
      createNotification,
      notificationSent: async () =>
        await expectJobCompleted(NotificationJob[JOB_NAME], { singletonKey: `notification.deploymentFailover.${failover.id}.${user.id}`, state: "completed" }),
      userId: user.id,
      token,
      newHost,
      oldHost: hostOf(1, fromProvider),
      singletonKey: options.singletonKey,
      interceptRecord: (content: string) => {
        const record = {
          id: faker.string.hexadecimal({ length: 32, casing: "lower", prefix: "" }),
          type: "CNAME",
          name: DOMAIN,
          content,
          ttl: 1,
          proxied: true
        };
        const cloudflare = () => nock(CLOUDFLARE_URL, { reqheaders: { authorization: `Bearer ${token}` } });
        cloudflare()
          .get(`/client/v4/zones/${zoneId}/dns_records`)
          .query({ type: "CNAME", "name.exact": DOMAIN })
          .reply(200, { result: [record] });

        return cloudflare()
          .patch(`/client/v4/zones/${zoneId}/dns_records/${record.id}`, { type: "CNAME", name: DOMAIN, content: newHost, ttl: 1, proxied: true })
          .reply(200, { result: { ...record, content: newHost } });
      },
      run: async () => {
        await enqueue(new UpdateFailoverDns({ failoverId: failover.id, walletId: wallet.id, organizationId, userId: user.id, dseq }), options);
        await startWorkers();
        await expectJobCompleted(UpdateFailoverDns[JOB_NAME], { singletonKey: options.singletonKey, state: "completed" });
      },
      readDnsChanges: async () => {
        const [row] = await container.resolve(DeploymentFailoverRepository).findPlacementHistoryOf(failover.id);
        return row.dnsChanges;
      }
    };
  }
});
