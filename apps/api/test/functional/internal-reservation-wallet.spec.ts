import { AuthzHttpService } from "@akashnetwork/http-sdk";
import { faker } from "@faker-js/faker";
import { afterAll, describe, expect, it, vi } from "bun:test";
import { container } from "tsyringe";

import { UserWalletRepository } from "@src/billing/repositories";
import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { CORE_CONFIG } from "@src/core/providers/config.provider";
import { app } from "@src/rest-app";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";
import { seedOrganizationWithOwner } from "@test/seeders/db/organization.seeder";
import { seedReservation } from "@test/seeders/db/reservation.seeder";
import { seedOrganizationWallet } from "@test/seeders/db/user-with-wallet.seeder";

afterAll(async () => {
  await container.dispose();
});

describe("POST /internal/v1/reservations/{reservationId}/wallet", () => {
  const internalToken = container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN;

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

describe("internal reservation wallet fundings", () => {
  const internalToken = container.resolve(CORE_CONFIG).INTERNAL_API_TOKEN;

  it("rejects a funding with no token", async () => {
    const { reservation } = await setup();

    const response = await fund(reservation.id, validBody(), { token: undefined });

    expect(response.status).toBe(401);
  });

  it("rejects a listing with the wrong token", async () => {
    const { reservation } = await setup();

    const response = await listFundings(reservation.id, { token: faker.string.alphanumeric(32) });

    expect(response.status).toBe(401);
  });

  it("answers 404 for funding a reservation that does not exist", async () => {
    const response = await fund(faker.string.uuid(), validBody());

    expect(response.status).toBe(404);
  });

  it.each([
    ["a zero amount", { amountCents: 0 }],
    ["a fractional amount", { amountCents: 10.5 }],
    ["no invoice", { stripeInvoiceId: "" }],
    ["no actor", { fundedBy: "" }]
  ])("answers 400 for %s", async (_case, override) => {
    const { reservation } = await setup();

    const response = await fund(reservation.id, { ...validBody(), ...override });

    expect(response.status).toBe(400);
  });

  it("answers an invoice already funded with its funding, and lists it", async () => {
    const { reservation } = await setup();
    const funding = await seedFunding(reservation.id);
    vi.spyOn(container.resolve(AuthzHttpService), "hasFeeAllowance").mockResolvedValue(true);

    const response = await fund(reservation.id, { ...validBody(), stripeInvoiceId: funding.stripeInvoiceId });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        id: funding.id,
        reservationId: reservation.id,
        stripeInvoiceId: funding.stripeInvoiceId,
        address: funding.address,
        amountCents: funding.amountCents,
        status: "landed",
        txHash: funding.txHash,
        fundedBy: funding.fundedBy,
        createdAt: funding.createdAt.toISOString()
      }
    });
    expect(await (await listFundings(reservation.id)).json()).toEqual({ data: [expect.objectContaining({ id: funding.id })] });
  });

  it("refuses an invoice that already funded another reservation", async () => {
    const { reservation } = await setup();
    const other = await setup();
    const funding = await seedFunding(other.reservation.id);

    const response = await fund(reservation.id, { ...validBody(), stripeInvoiceId: funding.stripeInvoiceId });

    expect(response.status).toBe(409);
  });

  it("lists no fundings for a reservation never funded", async () => {
    const { reservation } = await setup();

    const response = await listFundings(reservation.id);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [] });
  });

  it("answers 404 for listing a reservation that does not exist", async () => {
    const response = await listFundings(faker.string.uuid());

    expect(response.status).toBe(404);
  });

  async function seedFunding(reservationId: string) {
    const [funding] = await container
      .resolve<ApiPgDatabase>(POSTGRES_DB)
      .insert(resolveTable("ReservationFundings"))
      .values({
        reservationId,
        stripeInvoiceId: `in_${faker.string.alphanumeric(14)}`,
        address: createAkashAddress(),
        amountCents: 103_000,
        status: "landed",
        txHash: faker.string.hexadecimal({ length: 64, prefix: "" }).toUpperCase(),
        fundedBy: "finance@example.com"
      })
      .returning();

    return funding;
  }

  function validBody() {
    return { stripeInvoiceId: `in_${faker.string.alphanumeric(14)}`, amountCents: 103_000, fundedBy: "finance@example.com" };
  }

  async function setup() {
    const { organization } = await seedOrganizationWithOwner();
    const reservation = await seedReservation({ organizationId: organization.id });

    return { organization, reservation };
  }

  async function fund(reservationId: string, data: Record<string, unknown>, options: { token?: string } = { token: internalToken }) {
    return await app.request(`/internal/v1/reservations/${reservationId}/wallet/fundings`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(options.token ? { "x-console-internal-token": options.token } : {}) },
      body: JSON.stringify({ data })
    });
  }

  async function listFundings(reservationId: string, options: { token?: string } = { token: internalToken }) {
    return await app.request(`/internal/v1/reservations/${reservationId}/wallet/fundings`, {
      headers: options.token ? { "x-console-internal-token": options.token } : {}
    });
  }
});
