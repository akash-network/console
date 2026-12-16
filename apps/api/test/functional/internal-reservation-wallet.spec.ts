import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { afterAll, describe, expect, it } from "vitest";

import { UserWalletRepository } from "@src/billing/repositories";
import { CORE_CONFIG } from "@src/core/providers/config.provider";
import { app } from "@src/rest-app";

import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedReservation } from "@test/seeders/db/reservation.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";

describe("POST /internal/v1/reservations/{reservationId}/wallet", () => {
  const internalToken = container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN;

  afterAll(async () => {
    await container.dispose();
  });

  it("rejects a caller with no token", async () => {
    const { reservation } = await setup();

    const response = await ensureWallet(reservation.id, { token: undefined });

    expect(response.status).toBe(401);
  });

  it("rejects a caller with the wrong token", async () => {
    const { reservation } = await setup();

    const response = await ensureWallet(reservation.id, { token: faker.string.alphanumeric(32) });

    expect(response.status).toBe(401);
  });

  it("creates the reservation's wallet under its team with a derived address, no grant and no trial", async () => {
    const { reservation, organization } = await setup();

    const response = await ensureWallet(reservation.id);
    const body = (await response.json()) as { data: { id: number; address: string; reservationId: string } };

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ id: expect.any(Number), address: expect.stringMatching(/^akash1/), reservationId: reservation.id });
    await expect(container.resolve(UserWalletRepository).withReservationWallets().findById(body.data.id)).resolves.toMatchObject({
      organizationId: organization.id,
      reservationId: reservation.id,
      address: body.data.address,
      userId: null,
      isTrialing: false,
      activatedAt: null,
      deploymentAllowance: 0,
      feeAllowance: 0
    });
  });

  it("returns the same wallet when asked again", async () => {
    const { reservation } = await setup();

    const first = await (await ensureWallet(reservation.id)).json();
    const second = await (await ensureWallet(reservation.id)).json();

    expect(second).toEqual(first);
  });

  it("leaves the team's on-demand wallet as the team's wallet", async () => {
    const { reservation, organization } = await setup();
    const onDemandWallet = await seedOrganizationWallet({ organizationId: organization.id });

    await ensureWallet(reservation.id);

    await expect(container.resolve(UserWalletRepository).findOneByOrganizationId(organization.id)).resolves.toMatchObject({ id: onDemandWallet.id });
  });

  it("answers 404 for a reservation that does not exist", async () => {
    const response = await ensureWallet(faker.string.uuid());

    expect(response.status).toBe(404);
  });

  it("answers 400 for an id that is not a uuid", async () => {
    const response = await ensureWallet("not-a-uuid");

    expect(response.status).toBe(400);
  });

  async function setup() {
    const { organization } = await seedOrganizationWithOwner();
    const reservation = await seedReservation({ organizationId: organization.id });

    return { organization, reservation };
  }

  async function ensureWallet(reservationId: string, options: { token?: string } = { token: internalToken }) {
    return await app.request(`/internal/v1/reservations/${reservationId}/wallet`, {
      method: "POST",
      headers: options.token ? { "x-console-internal-token": options.token } : {}
    });
  }
});
