import { faker } from "@faker-js/faker";
import { subHours } from "date-fns";
import nock from "nock";
import * as fs from "node:fs";
import * as path from "node:path";
import { container } from "tsyringe";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { startJobQueues } from "@src/app/providers/jobs.provider";
import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { CORE_CONFIG, JOB_NAME } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { BidScreeningHttpService } from "@src/deployment/services/bid-screening-http/bid-screening-http.service";
import { AdvanceFailover } from "@src/failover/services/advance-failover/advance-failover.job";
import { app } from "@src/rest-app";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedDeploymentFailover } from "@test/seeders/db/deployment-failover.seeder";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createDeploymentInfoErrorSeed, createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createLeaseApiResponse } from "@test/seeders/lease-api-response.seeder";
import { findJobRows } from "@test/services/job-queue-harness";

const STATEFUL_SDL = fs
  .readFileSync(path.resolve(__dirname, "../mocks/hello-world-sdl.yml"), "utf8")
  .replace("    expose:", "    params: { storage: { data: { mount: /data } } }\n    expose:")
  .replace("- size: 512Mi", "- { name: data, size: 1Gi, attributes: { persistent: true, class: beta3 } }");

describe("Deployment failover", () => {
  beforeAll(async () => {
    await startJobQueues();
  }, 20_000);

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await container.dispose();
  });

  it("is off until the owner turns it on, and off again when they turn it off", async () => {
    const { alice } = await setup();

    expect(await read(alice)).toMatchObject({ status: 200, data: { isEnabled: false, eligibility: "eligible" } });
    expect(await write(alice, true)).toMatchObject({ status: 200, data: { isEnabled: true, eligibility: "eligible" } });
    expect(await read(alice)).toMatchObject({ status: 200, data: { isEnabled: true, eligibility: "eligible" } });
    expect(await write(alice, false)).toMatchObject({ status: 200, data: { isEnabled: false, eligibility: "eligible" } });
  });

  it("refuses to turn it on for an account on its trial", async () => {
    const { alice } = await setup({ isTrialing: true });

    expect((await write(alice, true)).status).toBe(402);
    expect(await read(alice)).toMatchObject({ status: 200, data: { isEnabled: false, eligibility: "trial", storesData: true, domains: [] } });
  });

  it("hides another user's deployment", async () => {
    const { alice, bob } = await setup();

    expect((await read({ ...bob, dseq: alice.dseq })).status).toBe(404);
    expect((await write({ ...bob, dseq: alice.dseq }, true)).status).toBe(404);
    expect(await read(alice)).toMatchObject({ data: { isEnabled: false } });
  });

  it("refuses a deployment the organization filed for a reservation, whose wallet is another", async () => {
    const { alice } = await setup({ isOwnedByReservation: true });

    expect((await read(alice)).status).toBe(404);
    expect((await write(alice, true)).status).toBe(404);
  });

  it("requires signing in", async () => {
    const { alice } = await setup();

    expect((await read({ ...alice, bearer: "" })).status).toBe(401);
    expect((await write({ ...alice, bearer: "" }, true)).status).toBe(401);
  });

  it("answers like an unknown path while the flag is off", async () => {
    const { alice } = await setup({ isFlagOn: false });

    expect((await read(alice)).status).toBe(404);
    expect((await write(alice, true)).status).toBe(404);
  });

  it("lists the moves of the owner's deployment to its owner alone", async () => {
    const { alice, bob } = await setup();
    const { id } = await seedDeploymentFailover({ ...alice.tenant, dseq: alice.dseq, status: "moved", toProvider: "akash1new", finishedAt: new Date() });

    expect(await listMoves(alice)).toMatchObject({
      status: 200,
      data: { canMoveWithoutData: false, moves: [{ id, status: "moved", toProvider: "akash1new" }] }
    });
    expect((await listMoves({ ...bob, dseq: alice.dseq })).status).toBe(404);
    expect((await listMoves({ ...alice, bearer: "" })).status).toBe(401);
  });

  it("moves a deployment left on an offline provider for its data once its owner lets go of the data", async () => {
    const provider = createAkashAddress();
    const { alice } = await setup({ liveLeaseWith: provider });
    vi.spyOn(container.resolve(BidScreeningHttpService), "findScreenedProviders").mockResolvedValue([createAkashAddress()]);
    await seedDeploymentFailover({
      ...alice.tenant,
      dseq: alice.dseq,
      reason: "provider_offline",
      status: "failed",
      outcome: "stores_data",
      fromProvider: provider,
      fromOseq: 1,
      createdAt: subHours(new Date(), 1),
      finishedAt: new Date()
    });
    expect(await listMoves(alice)).toMatchObject({ status: 200, data: { canMoveWithoutData: true } });

    expect(await moveWithoutData(alice, { acceptsDataLoss: true })).toMatchObject({
      status: 202,
      data: {
        canMoveWithoutData: false,
        moves: [
          { reason: "requested", status: "moving", fromProvider: provider },
          { status: "failed", outcome: "stores_data" }
        ]
      }
    });
    expect((await moveWithoutData(alice, { acceptsDataLoss: true })).status).toBe(409);
    expect(await findJobRows(AdvanceFailover[JOB_NAME], { data: { dseq: alice.dseq } })).toHaveLength(1);
  });

  it("moves a deployment without its data only when its owner accepts the loss and it is held back by it", async () => {
    const { alice, bob } = await setup();

    expect((await moveWithoutData(alice, { acceptsDataLoss: false })).status).toBe(400);
    expect((await moveWithoutData(alice, {})).status).toBe(400);
    expect((await moveWithoutData(alice, { acceptsDataLoss: true })).status).toBe(409);
    expect((await moveWithoutData({ ...bob, dseq: alice.dseq }, { acceptsDataLoss: true })).status).toBe(404);
    expect((await moveWithoutData({ ...alice, bearer: "" }, { acceptsDataLoss: true })).status).toBe(401);
  });

  it("hides the moves while the flag is off", async () => {
    const { alice } = await setup({ isFlagOn: false });

    expect((await listMoves(alice)).status).toBe(404);
    expect((await moveWithoutData(alice, { acceptsDataLoss: true })).status).toBe(404);
  });

  type Caller = { bearer: string; dseq: string };

  async function read(caller: Caller) {
    return await answerOf(await app.request(`/v1/deployments/${caller.dseq}/failover`, { headers: headersOf(caller) }));
  }

  async function write(caller: Caller, isEnabled: boolean) {
    return await answerOf(
      await app.request(`/v1/deployments/${caller.dseq}/failover`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...headersOf(caller) },
        body: JSON.stringify({ data: { isEnabled } })
      })
    );
  }

  async function listMoves(caller: Caller) {
    return await answerOf(await app.request(`/v1/deployments/${caller.dseq}/failover/moves`, { headers: headersOf(caller) }));
  }

  async function moveWithoutData(caller: Caller, data: object) {
    return await answerOf(
      await app.request(`/v1/deployments/${caller.dseq}/failover/moves`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headersOf(caller) },
        body: JSON.stringify({ data })
      })
    );
  }

  function headersOf({ bearer }: Caller): Record<string, string> {
    return bearer ? { authorization: `Bearer ${bearer}` } : {};
  }

  async function answerOf(response: Response) {
    if (!response.ok) return { status: response.status };

    return { status: response.status, data: ((await response.json()) as { data: unknown }).data };
  }

  async function setup(input: { isTrialing?: boolean; isFlagOn?: boolean; isOwnedByReservation?: boolean; liveLeaseWith?: string } = {}) {
    const [alice, bob] = await Promise.all([seedCaller(input), seedCaller(input)]);
    const auth0IdByBearer = new Map([alice, bob].map(caller => [caller.bearer, caller.auth0Id]));
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
      async header => auth0IdByBearer.get(header.replace(/^Bearer +/i, "")) ?? null
    );
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(
      flag => flag !== FeatureFlags.DEPLOYMENT_FAILOVER || (input.isFlagOn ?? true)
    );

    answerDeploymentsOnChain(
      [alice, bob].map(({ dseq, address }) => ({ dseq, owner: input.isOwnedByReservation ? createAkashAddress() : address })),
      input.liveLeaseWith
    );

    return { alice, bob };
  }

  function answerDeploymentsOnChain(deployments: { owner: string; dseq: string }[], liveLeaseWith?: string) {
    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(uri => uri.includes("/deployments/info"))
      .reply(uri => {
        const query = new URL(uri, "http://chain").searchParams;
        const found = deployments.find(({ owner, dseq }) => query.get("id.owner") === owner && query.get("id.dseq") === dseq);

        return found ? [200, createDeploymentInfoSeed(found)] : [404, createDeploymentInfoErrorSeed()];
      })
      .get(uri => uri.includes("/leases/list"))
      .reply(uri => {
        const query = new URL(uri, "http://chain").searchParams;
        const lease = { owner: query.get("filters.owner")!, dseq: query.get("filters.dseq")!, gseq: 1, oseq: 1, provider: liveLeaseWith, state: "active" };

        return [200, { leases: liveLeaseWith ? [createLeaseApiResponse(lease)] : [], pagination: { next_key: null, total: "0" } }];
      });
  }

  async function seedCaller({ isTrialing = false }: { isTrialing?: boolean }) {
    const auth0Id = `auth0|${faker.string.alphanumeric(24)}`;
    const { user, wallet, address } = await seedUserWithWallet({ isTrialing, user: { userId: auth0Id } });
    const { dseq } = await seedDeploymentSetting({ userId: user.id, sdl: STATEFUL_SDL });

    return {
      auth0Id,
      dseq,
      address,
      tenant: { walletId: wallet.id, organizationId: wallet.organizationId!, owner: address },
      bearer: faker.string.alphanumeric(40)
    };
  }
});
