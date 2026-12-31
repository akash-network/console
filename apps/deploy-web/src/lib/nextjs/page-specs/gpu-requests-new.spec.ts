import type { GetServerSidePropsContext } from "next";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { Session } from "@src/lib/auth0";
import { getServerSideProps } from "@src/pages/gpu-requests/new";
import { services } from "@src/services/app-di-container/server-di-container.service";

describe("/gpu-requests/new getServerSideProps", () => {
  it("returns not found when the reservations flag is off", async () => {
    const { result } = await setup({ reservationsEnabled: false, query: { reservation: "res-1" } });

    expect(result).toEqual({ notFound: true });
  });

  it("asks for the reservations flag", async () => {
    const { featureFlagService } = await setup({ reservationsEnabled: true, query: {} });

    expect(featureFlagService.isEnabledForCtx).toHaveBeenCalledWith("reservations", expect.anything(), { userId: "u1" });
  });

  it("opens the capacity request for the reservation when the flag is on", async () => {
    const { result } = await setup({ reservationsEnabled: true, query: { reservation: "res-1" } });

    expect(result).toEqual({ props: { capacityForReservationId: "res-1" } });
  });

  it("opens the plain request form when no reservation is named", async () => {
    const { result } = await setup({ reservationsEnabled: true, query: {} });

    expect(result).toEqual({ props: {} });
  });

  async function setup(input: { reservationsEnabled: boolean; query: Record<string, string> }) {
    const featureFlagService = mock<typeof services.featureFlagService>();
    featureFlagService.isEnabledForCtx.mockResolvedValue(input.reservationsEnabled);
    const session = mock<Session>({ user: { id: "u1" }, accessTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600 });

    const req = mock<GetServerSidePropsContext["req"]>({ url: "/gpu-requests/new" });
    req.headers = { host: "localhost" };

    const context: GetServerSidePropsContext & { services: typeof services } = {
      req,
      res: mock<GetServerSidePropsContext["res"]>(),
      query: input.query,
      params: {},
      resolvedUrl: "/gpu-requests/new",
      services: {
        ...services,
        userTracker: mock<typeof services.userTracker>(),
        getSession: vi.fn(async () => session),
        featureFlagService
      }
    };

    const result = await getServerSideProps(context);
    return { result, featureFlagService };
  }
});
