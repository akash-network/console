import { faker } from "@faker-js/faker";
import nock from "nock";
import { container } from "tsyringe";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { UserAuthTokenService } from "@src/auth/services/user-auth-token/user-auth-token.service";
import { CORE_CONFIG } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { app } from "@src/rest-app";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedDeploymentSetting } from "@test/seeders/db/deployment-setting.seeder";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createDeploymentInfoErrorSeed, createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";

describe("Deployment failover", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  afterAll(async () => {
    await container.dispose();
  });

  it("is off until the owner turns it on, and off again when they turn it off", async () => {
    const { alice } = await setup();

    expect(await read(alice)).toEqual({ status: 200, data: { isEnabled: false, eligibility: "eligible" } });
    expect(await write(alice, true)).toEqual({ status: 200, data: { isEnabled: true, eligibility: "eligible" } });
    expect(await read(alice)).toEqual({ status: 200, data: { isEnabled: true, eligibility: "eligible" } });
    expect(await write(alice, false)).toEqual({ status: 200, data: { isEnabled: false, eligibility: "eligible" } });
  });

  it("refuses to turn it on for an account on its trial", async () => {
    const { alice } = await setup({ isTrialing: true });

    expect((await write(alice, true)).status).toBe(402);
    expect(await read(alice)).toEqual({ status: 200, data: { isEnabled: false, eligibility: "trial" } });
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

  function headersOf({ bearer }: Caller): Record<string, string> {
    return bearer ? { authorization: `Bearer ${bearer}` } : {};
  }

  async function answerOf(response: Response) {
    if (!response.ok) return { status: response.status };

    return { status: response.status, data: ((await response.json()) as { data: unknown }).data };
  }

  async function setup(input: { isTrialing?: boolean; isFlagOn?: boolean; isOwnedByReservation?: boolean } = {}) {
    const [alice, bob] = await Promise.all([seedCaller(input), seedCaller(input)]);
    const auth0IdByBearer = new Map([alice, bob].map(caller => [caller.bearer, caller.auth0Id]));
    vi.spyOn(container.resolve(UserAuthTokenService), "getValidUserId").mockImplementation(
      async header => auth0IdByBearer.get(header.replace(/^Bearer +/i, "")) ?? null
    );
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(
      flag => flag !== FeatureFlags.DEPLOYMENT_FAILOVER || (input.isFlagOn ?? true)
    );

    answerDeploymentsOnChain([alice, bob].map(({ dseq, address }) => ({ dseq, owner: input.isOwnedByReservation ? createAkashAddress() : address })));

    return { alice, bob };
  }

  function answerDeploymentsOnChain(deployments: { owner: string; dseq: string }[]) {
    nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL)
      .persist()
      .get(uri => uri.includes("/deployments/info"))
      .reply(uri => {
        const query = new URL(uri, "http://chain").searchParams;
        const found = deployments.find(({ owner, dseq }) => query.get("id.owner") === owner && query.get("id.dseq") === dseq);

        return found ? [200, createDeploymentInfoSeed(found)] : [404, createDeploymentInfoErrorSeed()];
      })
      .get(uri => uri.includes("/leases/list"))
      .reply(200, { leases: [], pagination: { next_key: null, total: "0" } });
  }

  async function seedCaller({ isTrialing = false }: { isTrialing?: boolean }) {
    const auth0Id = `auth0|${faker.string.alphanumeric(24)}`;
    const { user, address } = await seedUserWithWallet({ isTrialing, user: { userId: auth0Id } });
    const { dseq } = await seedDeploymentSetting({ userId: user.id, sdl: "version: '2.0'" });

    return { auth0Id, dseq, address, bearer: faker.string.alphanumeric(40) };
  }
});
