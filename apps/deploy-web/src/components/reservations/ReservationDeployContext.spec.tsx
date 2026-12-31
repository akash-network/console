import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import type { SdlBuilderFormValuesType } from "@src/types";
import { defaultService } from "@src/utils/sdl/data";
import type { DEPENDENCIES } from "./ReservationDeployContext";
import {
  gpuRequestOf,
  requestedReservationIdOf,
  ReservationDeployProvider,
  retainedReservation,
  useRequestedReservation,
  useReservationDeploy,
  useReservedProviderPick,
  useUnavailableReservation
} from "./ReservationDeployContext";

import { act, renderHook } from "@testing-library/react";

describe(ReservationDeployProvider.name, () => {
  it("gives the requested reservation with only its own provider", () => {
    const { result } = setup({ requestedId: "r1" });

    expect(result.current.deploy?.reservation).toEqual(FIRST);
    expect(result.current.deploy?.providers.map(provider => provider.address)).toEqual(["akash1first"]);
  });

  it("gives the requested reservation even when it is not the team's first", () => {
    const { result } = setup({ requestedId: "r2" });

    expect(result.current.deploy?.reservation).toEqual(SECOND);
    expect(result.current.deploy?.providers.map(provider => provider.address)).toEqual(["akash1second"]);
  });

  it("deploys on no reservation when the URL names none, an unknown one, an ended one or one that hasn't started", () => {
    expect(setup({ requestedId: undefined }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "missing" }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "r3" }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "r4" }).result.current.deploy).toBeNull();
  });

  it("gives nothing with the flag off or without reservations", () => {
    expect(setup({ requestedId: "r1", isEnabled: false }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "r1", reservations: [] }).result.current.deploy).toBeNull();
    expect(setup({ requestedId: "r1", reservations: undefined }).result.current.deploy).toBeNull();
  });

  it("keeps the reservation once the URL drops the param", () => {
    const { result, rerender, input } = setup({ requestedId: "r1" });
    input.requestedId = undefined;
    rerender();

    expect(result.current.deploy?.reservation.id).toBe("r1");
  });

  it("keeps the reservation once a later URL of the same draft drops the param, and adopts the draft the URL gains", () => {
    const { result, rerender, input } = setup({ requestedId: "r1" });
    input.requestedId = undefined;
    input.draftId = "draft-a";
    rerender();
    expect(result.current.deploy?.reservation.id).toBe("r1");

    rerender();
    expect(result.current.deploy?.reservation.id).toBe("r1");
  });

  it("drops a reservation named before any draft once the draft it adopted gives way to another", () => {
    const { result, rerender, input } = setup({ requestedId: "r1" });
    input.requestedId = undefined;
    input.draftId = "draft-a";
    rerender();
    input.draftId = "draft-b";
    rerender();

    expect(result.current.deploy).toBeNull();
  });

  it("drops the reservation when the page moves on to another draft that names none", () => {
    const { result, rerender, input } = setup({ requestedId: "r1", draftId: "draft-a" });
    input.requestedId = undefined;
    input.draftId = "draft-b";
    rerender();

    expect(result.current.deploy).toBeNull();
    expect(result.current.requested).toBeNull();
  });

  it("says which reservation is asked for while the team's reservations load, then once they have", () => {
    expect(setup({ requestedId: "r1", reservations: undefined }).result.current.requested).toEqual({ id: "r1", isPending: true });
    expect(setup({ requestedId: "r1" }).result.current.requested).toEqual({ id: "r1", isPending: false });
    expect(setup({ requestedId: "missing" }).result.current.requested).toEqual({ id: "missing", isPending: false });
    expect(setup({ requestedId: "r1", reservations: undefined, isError: true }).result.current.requested).toEqual({ id: "r1", isPending: false });
  });

  it("asks for no reservation without an id or with the flag off", () => {
    expect(setup({ requestedId: undefined }).result.current.requested).toBeNull();
    expect(setup({ requestedId: "r1", isEnabled: false }).result.current.requested).toBeNull();
  });

  it("follows the URL when it names another reservation", () => {
    const { result, rerender, input } = setup({ requestedId: "r1" });
    input.requestedId = "r2";
    rerender();

    expect(result.current.deploy?.reservation.id).toBe("r2");
  });

  it("picks the reservation's provider when it can run the GPUs asked for", () => {
    const { result } = setup({ requestedId: "r2", gpu: { units: 2, model: "a100" } });

    expect(result.current.pick?.picked?.address).toBe("akash1second");
    expect(result.current.pick?.isAutoPicked).toBe(true);
    expect(result.current.pick?.request.serviceModels).toEqual([["a100"]]);
  });

  it("doesn't pick a reserved provider of another vendor for a service that asks only for a vendor", () => {
    const { result } = setup({ requestedId: "r1", gpu: { units: 2, vendor: "amd" } });

    expect(result.current.pick?.picked).toBeUndefined();
    expect(result.current.pick?.request.serviceVendors).toEqual([["amd"]]);
  });

  it("picks nothing when the reservation's provider can't run the GPUs asked for", () => {
    const { result } = setup({ requestedId: "r1", gpu: { units: 2, model: "a100" } });

    expect(result.current.pick?.picked).toBeUndefined();
    expect(result.current.pick?.providers.map(provider => provider.fits)).toEqual([false]);
  });

  it("keeps the provider chosen while it fits, and drops one that doesn't", () => {
    const fitting = setup({ requestedId: "r1" });
    act(() => fitting.result.current.pick?.choose("akash1first"));
    expect(fitting.result.current.pick?.picked?.address).toBe("akash1first");
    expect(fitting.result.current.pick?.isAutoPicked).toBe(false);

    const unfitting = setup({ requestedId: "r1", gpu: { units: 2, model: "a100" } });
    act(() => unfitting.result.current.pick?.choose("akash1first"));
    expect(unfitting.result.current.pick?.picked).toBeUndefined();
  });

  it("names the requested reservation as unavailable to a role that can't see the team's reservations", () => {
    const { result } = setup({ requestedId: "r1", reservations: undefined, isDeniedToRole: true });

    expect(result.current.deploy).toBeNull();
    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "denied" });
  });

  it("settles a requested reservation as not found for an account with no team, instead of waiting forever", () => {
    const { result } = setup({ requestedId: "r1", reservations: undefined, hasNoTeam: true });

    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "not-found" });
    expect(result.current.requested).toEqual({ id: "r1", isPending: false });
  });

  it("names the requested reservation as unavailable when the team's memberships fail to load", () => {
    const { result } = setup({ requestedId: "r1", reservations: undefined, membershipsFailed: true });

    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "failed" });
  });

  it("names the requested reservation as unavailable when the team's reservations fail to load", () => {
    expect(setup({ requestedId: "r1", reservations: undefined, isError: true }).result.current.unavailable).toEqual({ reservationId: "r1", reason: "failed" });
  });

  it("names the requested reservation as not found when the team has no running reservation with that id", () => {
    expect(setup({ requestedId: "r3", reservations: [ENDED] }).result.current.unavailable).toEqual({ reservationId: "r3", reason: "not-found" });
    expect(setup({ requestedId: "missing" }).result.current.unavailable).toEqual({ reservationId: "missing", reason: "not-found" });
    expect(setup({ requestedId: "r1", reservations: [] }).result.current.unavailable).toEqual({ reservationId: "r1", reason: "not-found" });
  });

  it("says when a requested reservation that hasn't started yet starts", () => {
    expect(setup({ requestedId: "r4" }).result.current.unavailable).toEqual({ reservationId: "r4", reason: "upcoming", startsAt: "2027-07-01" });
  });

  it("keeps the unavailable reservation once the URL drops the param", () => {
    const { result, rerender, input } = setup({ requestedId: "r1", reservations: undefined, isDeniedToRole: true });
    input.requestedId = undefined;
    rerender();

    expect(result.current.unavailable).toEqual({ reservationId: "r1", reason: "denied" });
  });

  it("names nothing as unavailable when the deploy runs on a reservation, while loading, without a requested id, or with the flag off", () => {
    expect(setup({ requestedId: "r1" }).result.current.unavailable).toBeNull();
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
    draftId?: string;
    isEnabled?: boolean;
    reservations?: TeamReservation[];
    isDeniedToRole?: boolean;
    isError?: boolean;
    membershipsFailed?: boolean;
    hasNoTeam?: boolean;
    gpu?: { units: number; model?: string; vendor?: string };
  }) {
    const dependencies: typeof DEPENDENCIES = {
      useFlag: () => input.isEnabled ?? true,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          isError: !!input.membershipsFailed,
          isLoading: false,
          activeOrganization: input.hasNoTeam
            ? undefined
            : mock<NonNullable<ReturnType<typeof DEPENDENCIES.useActiveOrganization>["activeOrganization"]>>({ type: "team" })
        }),
      useRequestedReservationId: () => input.requestedId,
      useDraftId: () => input.draftId,
      useTeamReservationsQuery: () =>
        mock<ReturnType<typeof DEPENDENCIES.useTeamReservationsQuery>>({
          data: "reservations" in input ? input.reservations : [FIRST, SECOND, ENDED, UPCOMING],
          isError: !!input.isError,
          isDeniedToRole: !!input.isDeniedToRole
        }),
      useNow: () => new Date("2027-06-01T00:00:00.000Z")
    };
    const service = defaultService("p1");
    const services = input.gpu
      ? [
          {
            ...service,
            profile: { ...service.profile, hasGpu: true, gpu: input.gpu.units, gpuModels: [{ vendor: input.gpu.vendor ?? "nvidia", name: input.gpu.model }] }
          }
        ]
      : [service];
    const Wrapper = ({ children }: { children: ReactNode }) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: { services, placements: [], endpoints: [] } });
      return (
        <FormProvider {...form}>
          <ReservationDeployProvider dependencies={dependencies}>{children}</ReservationDeployProvider>
        </FormProvider>
      );
    };
    const rendered = renderHook(
      () => ({
        deploy: useReservationDeploy(),
        pick: useReservedProviderPick(),
        unavailable: useUnavailableReservation(),
        requested: useRequestedReservation()
      }),
      { wrapper: Wrapper }
    );
    return { ...rendered, input };
  }
});

describe(retainedReservation.name, () => {
  it("takes the id the URL names, with its draft", () => {
    expect(retainedReservation(undefined, "r1", "draft-a")).toEqual({ id: "r1", draftId: "draft-a" });
    expect(retainedReservation({ id: "r1", draftId: "draft-a" }, "r2", "draft-a")).toEqual({ id: "r2", draftId: "draft-a" });
    expect(retainedReservation({ id: "r1", draftId: "draft-a" }, "r1", "draft-b")).toEqual({ id: "r1", draftId: "draft-b" });
  });

  it("returns the same record while nothing changes", () => {
    const retained = { id: "r1", draftId: "draft-a" };
    expect(retainedReservation(retained, "r1", "draft-a")).toBe(retained);
    expect(retainedReservation(retained, undefined, "draft-a")).toBe(retained);
  });

  it("keeps none when none was named", () => {
    expect(retainedReservation(undefined, undefined, "draft-a")).toBeUndefined();
  });

  it("binds an id named before any draft to the draft the URL gains, and drops it for another draft", () => {
    expect(retainedReservation({ id: "r1", draftId: undefined }, undefined, "draft-a")).toEqual({ id: "r1", draftId: "draft-a" });
    expect(retainedReservation({ id: "r1", draftId: "draft-a" }, undefined, "draft-b")).toBeUndefined();
    expect(retainedReservation({ id: "r1", draftId: "draft-a" }, undefined, undefined)).toBeUndefined();
  });
});

describe(requestedReservationIdOf.name, () => {
  it("reads the reservation the URL names", () => {
    expect(requestedReservationIdOf(new URLSearchParams("reservation=r1"))).toBe("r1");
  });

  it("reads none from a blank or missing param, or without search params", () => {
    expect(requestedReservationIdOf(new URLSearchParams("reservation="))).toBeUndefined();
    expect(requestedReservationIdOf(new URLSearchParams())).toBeUndefined();
    expect(requestedReservationIdOf(null)).toBeUndefined();
  });

  it("reads none while a template is being authored", () => {
    expect(requestedReservationIdOf(new URLSearchParams("templateMode=new&reservation=r1"))).toBeUndefined();
    expect(requestedReservationIdOf(new URLSearchParams("templateMode=edit&reservation=r1"))).toBeUndefined();
  });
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
      models: ["h100"],
      serviceModels: [["h100"], []],
      serviceVendors: [[], ["nvidia"]]
    });
  });

  it("keeps a vendor as any-model only when the service names none of its models, as the SDL does", () => {
    const base = defaultService("p1");
    const service = {
      ...base,
      profile: {
        ...base.profile,
        hasGpu: true,
        gpu: 1,
        gpuModels: [
          { vendor: "nvidia", name: "h100" },
          { vendor: "nvidia", name: "" }
        ]
      }
    };

    expect(gpuRequestOf([service]).serviceVendors).toEqual([[]]);
  });

  it("counts a service without replicas once", () => {
    const base = defaultService("p1");
    expect(gpuRequestOf([{ ...base, count: 0, profile: { ...base.profile, hasGpu: true, gpu: 2, gpuModels: [] } }])).toEqual({
      units: 2,
      models: [],
      serviceModels: [[]],
      serviceVendors: [[]]
    });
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

const UPCOMING: TeamReservation = { ...FIRST, id: "r4", providerAddress: "akash1upcoming", startsAt: "2027-07-01" };
