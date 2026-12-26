import nock from "nock";
import { container } from "tsyringe";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { startJobQueues } from "@src/app/providers/jobs.provider";
import type { WalletListOutputResponse } from "@src/billing/http-schemas/wallet.schema";
import { BILLING_CONFIG } from "@src/billing/providers";
import { CORE_CONFIG } from "@src/core";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import { app } from "@src/rest-app";

import { seedOrganizationMember, seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedReservation } from "@test/seeders/db/reservation.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";
import { createDeploymentGrantResponseSeed } from "@test/seeders/deployment-grant-response.seeder";
import { createDeploymentInfoSeed } from "@test/seeders/deployment-info.seeder";
import { createFeeAllowanceResponse } from "@test/seeders/fee-allowance-response.seeder";
import { WalletTestingService } from "@test/services/wallet-testing.service";

describe("Deploying on a reservation", () => {
  const walletService = new WalletTestingService(app);

  beforeAll(async () => {
    await startJobQueues();
  }, 20_000);

  afterEach(() => {
    vi.restoreAllMocks();
    nock.cleanAll();
  });

  describe("with the reservations flag off", () => {
    it("ignores the reservation header and signs with the team's wallet, as without it", async () => {
      const { headers, teamWallet, reservation, signedIndexes } = await setup({ flagEnabled: false });

      const response = await closeDeployment({ ...headers, "x-reservation-id": reservation.id });

      expect(response.status).toBe(200);
      expect(signedIndexes).toEqual([teamWallet.id]);
    });

    it("lists the team's wallet, not the reservation's", async () => {
      const { headers, user, teamWallet, reservation } = await setup({ flagEnabled: false });

      const body = await listWallets(user.id, { ...headers, "x-reservation-id": reservation.id });

      expect(body.data.map(wallet => wallet.id)).toEqual([teamWallet.id]);
    });
  });

  describe("with the reservations flag on", () => {
    it("signs with the team's wallet when the request names no reservation", async () => {
      const { headers, teamWallet, signedIndexes } = await setup();

      const response = await closeDeployment(headers);

      expect(response.status).toBe(200);
      expect(signedIndexes).toEqual([teamWallet.id]);
    });

    it("signs with the reservation's wallet when the request names the team's reservation", async () => {
      const { headers, reservation, reservationWallet, signedIndexes } = await setup();

      const response = await closeDeployment({ ...headers, "x-reservation-id": reservation.id });

      expect(response.status).toBe(200);
      expect(signedIndexes).toEqual([reservationWallet.id]);
    });

    it("lists the reservation's wallet when the request names the team's reservation", async () => {
      const { headers, user, reservation, reservationWallet } = await setup();

      const body = await listWallets(user.id, { ...headers, "x-reservation-id": reservation.id });

      expect(body.data.map(wallet => wallet.id)).toEqual([reservationWallet.id]);
    });

    it("refuses another team's reservation and signs nothing", async () => {
      const { headers, signedIndexes } = await setup();
      const { organization: otherTeam } = await seedOrganizationWithOwner();
      const otherReservation = await seedReservation({ organizationId: otherTeam.id });
      await seedOrganizationWallet({ organizationId: otherTeam.id, reservationId: otherReservation.id });

      const response = await closeDeployment({ ...headers, "x-reservation-id": otherReservation.id });

      expect(response.status).toBe(403);
      expect(signedIndexes).toEqual([]);
    });

    it("refuses the team's reservation outside its term and signs nothing", async () => {
      const { headers, team, signedIndexes } = await setup();
      const ended = await seedReservation({ organizationId: team.id, startsAt: "2020-01-01", endsAt: "2020-12-31" });
      await seedOrganizationWallet({ organizationId: team.id, reservationId: ended.id });

      const response = await closeDeployment({ ...headers, "x-reservation-id": ended.id });

      expect(response.status).toBe(403);
      expect(signedIndexes).toEqual([]);
    });

    it("refuses a viewer, who may not sign with the reservation's wallet either", async () => {
      const { headers, reservation, signedIndexes } = await setup({ role: "viewer" });

      const response = await closeDeployment({ ...headers, "x-reservation-id": reservation.id });

      expect(response.status).toBe(403);
      expect(signedIndexes).toEqual([]);
    });
  });

  async function closeDeployment(headers: Record<string, string>) {
    return await app.request("/v1/deployments/123", { method: "DELETE", headers });
  }

  async function listWallets(userId: string, headers: Record<string, string>) {
    const response = await app.request(`/v1/wallets?userId=${userId}`, { headers });
    expect(response.status).toBe(200);

    return (await response.json()) as WalletListOutputResponse;
  }

  async function setup(input: { flagEnabled?: boolean; role?: "admin" | "viewer" } = {}) {
    const flagEnabled = input.flagEnabled ?? true;
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => flagEnabled && flag === FeatureFlags.RESERVATIONS);

    const signedIndexes: number[] = [];
    nock(container.resolve(BILLING_CONFIG).TX_SIGNER_BASE_URL)
      .persist()
      .post("/v1/tx/funding")
      .reply(200, { data: { code: 0, hash: "SOME_HASH", rawLog: "[]" } })
      .post("/v1/tx/derived", body => {
        signedIndexes.push(body.data.derivationIndex);
        return true;
      })
      .reply(200, { data: { code: 0, hash: "SOME_HASH", rawLog: "[]" } });

    const restApi = nock(container.resolve(CORE_CONFIG).REST_API_NODE_URL).persist();
    restApi
      .get(/\/cosmos\/feegrant\/v1beta1\/allowance\/.*\/.*/)
      .reply(200, createFeeAllowanceResponse({ amount: "5000000" }))
      .get(/\/cosmos\/feegrant\/v1beta1\/allowances\/.*/)
      .reply(200, { allowances: [createFeeAllowanceResponse()] })
      .get(/\/cosmos\/authz\/v1beta1\/grants\?.*/)
      .reply(200, createDeploymentGrantResponseSeed({ amount: "5000000", grantType: "/akash.escrow.v1.DepositAuthorization" }));

    const { user, token } = await walletService.createUserAndWallet();
    const { organization: team } = await seedOrganizationWithOwner();
    await seedOrganizationMember({ organizationId: team.id, userId: user.id, role: input.role ?? "admin" });
    const teamWallet = await seedOrganizationWallet({ organizationId: team.id, activatedAt: new Date() });
    const reservation = await seedReservation({ organizationId: team.id, startsAt: "2020-01-01", endsAt: "2099-12-31" });
    const reservationWallet = await seedOrganizationWallet({ organizationId: team.id, reservationId: reservation.id, activatedAt: new Date() });

    for (const owner of [teamWallet.address, reservationWallet.address]) {
      restApi
        .get(uri => uri.includes("/deployments/info") && uri.includes(owner))
        .reply(200, createDeploymentInfoSeed({ owner, dseq: "123" }))
        .get(uri => uri.includes("/leases/list") && uri.includes(owner))
        .reply(200, { leases: [], pagination: { next_key: null, total: "0" } });
    }

    const headers = { authorization: `Bearer ${token}`, "x-organization-id": team.id };

    return { headers, user, team, teamWallet, reservation, reservationWallet, signedIndexes };
  }
});
