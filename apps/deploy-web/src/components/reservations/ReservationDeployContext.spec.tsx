import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { SdlBuilderFormValuesType } from "@src/types";
import { defaultService } from "@src/utils/sdl/data";
import type { DEPENDENCIES } from "./ReservationDeployContext";
import { gpuRequestOf, ReservationDeployProvider, useReservationDeploy, useReservedProviderPick, useUnavailableReservation } from "./ReservationDeployContext";

import { act, renderHook } from "@testing-library/react";

describe(ReservationDeployProvider.name, () => {
  it("gives the requested reservation with the providers of the team's active reservations", () => {
    const { result } = setup({ requestedId: "r1" });

    expect(result.current.deploy?.reservation).toEqual(FIRST);
    expect(result.current.deploy?.providers.map(provider => provider.address)).toEqual(["akash1first", "akash1second"]);
  });

  it("gives the requested reservation even when it is not the team's first", () => {
    expect(setup({ requestedId: "r2" }).result.current.deploy?.reservation).toEqual(SECOND);
  });

  it("falls back to the team's first active reservation without the param, with an unknown id or with an ended one", () => {
    expect(setup({ requestedId: undefined }).result.current.deploy?.reservation.id).toBe("r1");
    expect(setup({ requestedId: "missing" }).result.current.deploy?.reservation.id).toBe("r1");
    expect(setup({ requestedId: "r3" }).result.current.deploy?.reservation.id).toBe("r1");
  });

  it("gives nothing with the flag off, without reservations, or when every reservation has ended", () => {
    expect(setup({ requestedId: "r1", isEnabled: false }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: undefined, reservations: [] }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: undefined, reservations: undefined }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "r3", reservations: [ENDED] }).result.current.deploy).toBeNull();
  });

  it("keeps the reservation once the URL drops the param", () => {
    const { result, rerender, input } = setup({ requestedId: "r1" });
    input.requestedId = undefined;
    rerender();

    expect(result.current.deploy?.reservation.id).toBe("r1");
  });

  it("picks the only provider that can run the GPUs asked for", () => {
    const { result } = setup({ requestedId: "r1", gpu: { units: 2, model: "a100" } });

    expect(result.current.pick?.picked?.address).toBe("akash1second");
    expect(result.current.pick?.isAutoPicked).toBe(true);
    expect(result.current.pick?.providers.map(provider => provider.fits)).toEqual([false, true]);
  });

  it("waits for a choice when several providers fit, then keeps the one chosen", () => {
    const { result } = setup({ requestedId: "r1" });
    expect(result.current.pick?.picked).toBeUndefined();
    expect(result.current.pick?.isAutoPicked).toBe(false);

    act(() => result.current.pick?.choose("akash1second"));

    expect(result.current.pick?.picked?.address).toBe("akash1second");
    expect(result.current.pick?.isAutoPicked).toBe(false);
  });

  it("ignores a chosen provider that no longer fits", () => {
    const { result } = setup({ requestedId: "r1", gpu: { units: 2, model: "a100" } });
    act(() => result.current.pick?.choose("akash1first"));

    expect(result.current.pick?.picked?.address).toBe("akash1second");
  });

  it("names the requested reservation as unavailable to a role that can't see the team's reservations", () => {
    const { result } = setup({ requestedId: "r1", reservations: undefined, isDeniedToRole: true });

    expect(result.current.deploy).toBeNull();
    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "denied" });
  });

  it("names the requested reservation as unavailable when the team's reservations fail to load", () => {
    expect(setup({ requestedId: "r1", reservations: undefined, isError: true }).result.current.unavailable).toEqual({ reservationId: "r1", reason: "failed" });
  });

  it("names the requested reservation as not found when the team has no active reservation to deploy on", () => {
    expect(setup({ requestedId: "r3", reservations: [ENDED] }).result.current.unavailable).toEqual({ reservationId: "r3", reason: "not-found" });
    expect(setup({ requestedId: "r1", reservations: [] }).result.current.unavailable).toEqual({ reservationId: "r1", reason: "not-found" });
  });

  it("keeps the unavailable reservation once the URL drops the param", () => {
    const { result, rerender, input } = setup({ requestedId: "r1", reservations: undefined, isDeniedToRole: true });
    input.requestedId = undefined;
    rerender();

    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "denied" });
  });

  it("names nothing as unavailable when the deploy runs on a reservation, while loading, without a requested id, or with the flag off", () => {
    expect(setup({ requestedId: "r1" }).result.current.unavailable).toBeNull();
    expect(setup({ requestedId: "missing" }).result.current.unavailable).toBeNull();
    expect(setup({ requestedId: "r1", reservations: undefined }).result.current.unavailable).toBeNull();
    expect(setup({ requestedId: undefined, reservations: [], isDeniedToRole: true, isError: true }).result.current.unavailable).toBeNull();
    expect(setup({ requestedId: "r1", isEnabled: false, reservations: undefined, isDeniedToRole: true, isError: true }).result.current.unavailable).toBeNull();
    expect(setup({ requestedId: "r1", isEnabled: false, reservations: [] }).result.current.unavailable).toBeNull();
  });

  it("gives no pick outside a reservation", () => {
    expect(setup({ requestedId: undefined, isEnabled: false }).result.current.pick).toBeNull();
  });

  function setup(input: {
    requestedId: string | undefined;
    isEnabled?: boolean;
    reservations?: TeamReservation[];
    isDeniedToRole?: boolean;
    isError?: boolean;
    gpu?: { units: number; model: string };
  }) {
    const dependencies: typeof DEPENDENCIES = {
      useFlag: () => input.isEnabled ?? true,
      useRequestedReservationId: () => input.requestedId,
      useTeamReservationsQuery: () =>
        mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({
          data: "reservations" in input ? input.reservations : [FIRST, SECOND, ENDED],
          isError: !!input.isError,
          isDeniedToRole: !!input.isDeniedToRole
        }),
      useNow: () => new Date("2027-06-01T00:00:00.000Z")
    };
    const service = defaultService("p1");
    const services = input.gpu
      ? [{ ...service, profile: { ...service.profile, hasGpu: true, gpu: input.gpu.units, gpuModels: [{ vendor: "nvidia", name: input.gpu.model }] } }]
      : [service];
    const Wrapper = ({ children }: { children: ReactNode }) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: { services, placements: [], endpoints: [] } });
      return (
        <FormProvider {...form}>
          <ReservationDeployProvider dependencies={dependencies}>{children}</ReservationDeployProvider>
        </FormProvider>
      );
    };
    const rendered = renderHook(() => ({ deploy: useReservationDeploy(), pick: useReservedProviderPick(), unavailable: useUnavailableReservation() }), {
      wrapper: Wrapper
    });
    return { ...rendered, input };
  }
});

describe(gpuRequestOf.name, () => {
  it("adds up GPUs across services and their replicas and lists the named models", () => {
    const base = defaultService("p1");
    const withGpu = (gpu: number, count: number, names: string[]) => ({
      ...base,
      count,
      profile: { ...base.profile, hasGpu: true, gpu, gpuModels: names.map(name => ({ vendor: "nvidia", name })) }
    });

    expect(
      gpuRequestOf([withGpu(2, 3, ["h100"]), withGpu(1, 1, [""]), base, { ...withGpu(4, 1, ["a100"]), profile: { ...base.profile, hasGpu: false, gpu: 4 } }])
    ).toEqual({
      units: 7,
      models: ["h100"]
    });
  });

  it("counts a service without replicas once", () => {
    const base = defaultService("p1");
    expect(gpuRequestOf([{ ...base, count: 0, profile: { ...base.profile, hasGpu: true, gpu: 2, gpuModels: [] } }])).toEqual({ units: 2, models: [] });
  });
});

const FIRST: TeamReservation = {
  id: "r1",
  providerAddress: "akash1first",
  gpuModel: "H100",
  gpuCount: 8,
  startsAt: "2027-01-01",
  endsAt: "2027-12-31",
  monthlyFeeCents: 100
};

const SECOND: TeamReservation = { ...FIRST, id: "r2", providerAddress: "akash1second", gpuModel: "A100", gpuCount: 2 };

const ENDED: TeamReservation = { ...FIRST, id: "r3", providerAddress: "akash1ended", endsAt: "2027-02-28" };
