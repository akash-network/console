import { faker } from "@faker-js/faker";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ReservationOutput, ReservationRepository } from "@src/billing/repositories/reservation/reservation.repository";
import type { UserWalletOutput, UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import type { CreateLogger } from "@src/core/providers/logging.provider";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import type { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { OrganizationContext } from "@src/organization/types/organization-context";
import {
  RESERVATION_NOT_AVAILABLE_MESSAGE,
  RESERVATION_NOT_IN_TERM_MESSAGE,
  RESERVATION_WITHOUT_WALLET_MESSAGE,
  ReservationContextResolver
} from "./reservation-context.resolver";

describe(ReservationContextResolver.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves a request that names no reservation as it is, without reading the flag", async () => {
    const { resolver, featureFlagsService, reservationRepository } = setup();

    await expect(resolver.resolve({ reservationHeader: undefined, organizationContext: teamContext(TEAM_ID) })).resolves.toBeUndefined();
    expect(featureFlagsService.isEnabled).not.toHaveBeenCalled();
    expect(reservationRepository.findById).not.toHaveBeenCalled();
  });

  it("ignores the header while the reservations flag is off, without reading the reservation", async () => {
    const { resolver, reservation, featureFlagsService, reservationRepository } = setup({ flagEnabled: false });

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(TEAM_ID) })).resolves.toBeUndefined();
    expect(featureFlagsService.isEnabled).toHaveBeenCalledWith(FeatureFlags.RESERVATIONS);
    expect(reservationRepository.findById).not.toHaveBeenCalled();
  });

  it("resolves the team's own reservation within its term to its wallet", async () => {
    const { resolver, reservation, wallet } = setup();

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(TEAM_ID) })).resolves.toEqual({
      reservationId: reservation.id,
      walletId: wallet.id
    });
  });

  it("refuses another team's reservation and logs who asked for it", async () => {
    const { resolver, reservation, logger, userWalletRepository } = setup();
    const otherTeam = faker.string.uuid();

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(otherTeam) })).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_NOT_AVAILABLE_MESSAGE
    });
    expect(userWalletRepository.findOneByReservationId).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith({
      event: "RESERVATION_CONTEXT_REFUSED",
      reason: "not_this_team",
      organizationId: otherTeam,
      reservationId: reservation.id
    });
  });

  it("refuses a reservation when the request acts for no organization", async () => {
    const { resolver, reservation, reservationRepository } = setup();

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: undefined })).rejects.toMatchObject({ status: 403 });
    expect(reservationRepository.findById).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a uuid without reading the database", async () => {
    const { resolver, reservationRepository } = setup();

    await expect(resolver.resolve({ reservationHeader: "not-a-uuid", organizationContext: teamContext(TEAM_ID) })).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_NOT_AVAILABLE_MESSAGE
    });
    expect(reservationRepository.findById).not.toHaveBeenCalled();
  });

  it("refuses a reservation that doesn't exist", async () => {
    const { resolver } = setup({ reservationFound: false });

    await expect(resolver.resolve({ reservationHeader: faker.string.uuid(), organizationContext: teamContext(TEAM_ID) })).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_NOT_AVAILABLE_MESSAGE
    });
  });

  it.each([
    ["the day before its term", "2030-01-31T23:59:59Z"],
    ["the day after its term", "2030-03-01T00:00:00Z"]
  ])("refuses the reservation %s", async (_, now) => {
    vi.useFakeTimers({ now: new Date(now) });
    const { resolver, reservation, userWalletRepository } = setup();

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(TEAM_ID) })).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_NOT_IN_TERM_MESSAGE
    });
    expect(userWalletRepository.findOneByReservationId).not.toHaveBeenCalled();
  });

  it.each([
    ["first", "2030-02-01T00:00:00Z"],
    ["last", "2030-02-28T23:59:59Z"]
  ])("accepts the reservation on the %s day of its term", async (_, now) => {
    vi.useFakeTimers({ now: new Date(now) });
    const { resolver, reservation, wallet } = setup();

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(TEAM_ID) })).resolves.toEqual({
      reservationId: reservation.id,
      walletId: wallet.id
    });
  });

  it("refuses a reservation whose wallet Console hasn't created yet", async () => {
    const { resolver, reservation } = setup({ walletFound: false });

    await expect(resolver.resolve({ reservationHeader: reservation.id, organizationContext: teamContext(TEAM_ID) })).rejects.toMatchObject({
      status: 403,
      message: RESERVATION_WITHOUT_WALLET_MESSAGE
    });
  });

  function setup(input: { flagEnabled?: boolean; reservationFound?: boolean; walletFound?: boolean } = {}) {
    if (!vi.isFakeTimers()) vi.useFakeTimers({ now: new Date("2030-02-15T12:00:00Z") });

    const reservation: ReservationOutput = {
      id: faker.string.uuid(),
      organizationId: TEAM_ID,
      providerAddress: "akash1provider",
      gpuModel: "gpu-model",
      gpuCount: 1,
      startsAt: "2030-02-01",
      endsAt: "2030-02-28",
      monthlyFeeCents: 100,
      stripeSubscriptionId: null,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    const wallet = { id: faker.number.int({ min: 1, max: 10_000 }), reservationId: reservation.id } as UserWalletOutput;

    const featureFlagsService = mock<FeatureFlagsService>({ isEnabled: vi.fn(() => input.flagEnabled ?? true) });
    const reservationRepository = mock<ReservationRepository>({
      findById: vi.fn(async (id: string) => (input.reservationFound === false || id !== reservation.id ? undefined : reservation))
    });
    const userWalletRepository = mock<UserWalletRepository>({
      findOneByReservationId: vi.fn(async () => (input.walletFound === false ? undefined : wallet))
    });
    const logger = mock<ReturnType<CreateLogger>>();
    const resolver = new ReservationContextResolver(
      featureFlagsService,
      reservationRepository,
      userWalletRepository,
      vi.fn<CreateLogger>(() => logger)
    );

    return { resolver, reservation, wallet, featureFlagsService, reservationRepository, userWalletRepository, logger };
  }
});

const TEAM_ID = faker.string.uuid();

function teamContext(organizationId: string): OrganizationContext {
  return { organizationId, organizationType: "team", role: "member", projectScope: { kind: "all" } };
}
