"use client";
import type { FC, ReactNode } from "react";
import { createContext, useContext, useState } from "react";
import { useWatch } from "react-hook-form";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { useSearchParams } from "next/navigation";

import { useActiveOrganization } from "@src/context/OrganizationProvider/OrganizationProvider";
import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { GpuRequest, ReservedProvider } from "./reservationDeployPreview";
import { mockReservedProviders, providerFits } from "./reservationDeployPreview";
import { hasStarted, useNow } from "./reservationFormat";
import { isReservationActive } from "./reservedDeployments";

export type ReservationDeploy = {
  reservation: TeamReservation;
  providers: ReservedProvider[];
  chosenAddress: string | undefined;
  chooseProvider: (address: string) => void;
};

/** The reservation a deploy asks for, while the team's reservations load or once they have. */
export type RequestedReservation = { id: string; isPending: boolean };

type RetainedReservation = { id: string; draftId: string | undefined };

/** Why the reservation the URL names can't be used, so the deploy goes to the open market. */
export type UnavailableReservation = { reservationId: string; reason: "denied" | "failed" | "not-found" | "upcoming"; startsAt?: string };

export type FittingProvider = ReservedProvider & { fits: boolean };

export type ReservedProviderPick = {
  providers: FittingProvider[];
  picked: FittingProvider | undefined;
  request: GpuRequest;
  isAutoPicked: boolean;
  choose: (address: string) => void;
};

const ReservationDeployContext = createContext<ReservationDeploy | null>(null);
const UnavailableReservationContext = createContext<UnavailableReservation | null>(null);
const RequestedReservationContext = createContext<RequestedReservation | null>(null);

export const DEPENDENCIES = { useFlag, useActiveOrganization, useTeamReservationsQuery, useRequestedReservationId, useDraftId, useNow };

type Props = { children: ReactNode; dependencies?: typeof DEPENDENCIES };

/**
 * Deploys only on the running reservation the URL names, and only on that reservation's providers. Without one in the URL nothing changes,
 * so reconfiguring or recovering an open-market deployment never turns into a reservation deploy. Keeps the id while a later URL of the same
 * draft drops it.
 */
export const ReservationDeployProvider: FC<Props> = ({ children, dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const requestedId = d.useRequestedReservationId();
  const draftId = d.useDraftId();
  const [retained, setRetained] = useState(() => retainedReservation(undefined, requestedId, draftId));
  const current = retainedReservation(retained, requestedId, draftId);
  if (current !== retained) setRetained(current);
  const reservationId = current?.id;
  const { isError: membershipsFailed, isLoading: isLoadingMemberships, activeOrganization } = d.useActiveOrganization();
  const hasNoTeam = !isLoadingMemberships && !membershipsFailed && !activeOrganization;
  const { data: reservations, isError, isDeniedToRole } = d.useTeamReservationsQuery();
  const now = d.useNow();
  const [chosenAddress, setChosenAddress] = useState<string>();
  const reservation =
    isEnabled && reservationId ? reservations?.find(candidate => candidate.id === reservationId && isReservationActive(candidate, now)) : undefined;

  const value = reservation ? { reservation, providers: mockReservedProviders([reservation]), chosenAddress, chooseProvider: setChosenAddress } : null;
  const upcoming = reservations?.find(candidate => candidate.id === reservationId && !hasStarted(candidate.startsAt, now));
  const unavailableReason = isDeniedToRole
    ? "denied"
    : isError || membershipsFailed
      ? "failed"
      : upcoming
        ? "upcoming"
        : reservations || hasNoTeam
          ? "not-found"
          : undefined;
  const unavailable: UnavailableReservation | null =
    isEnabled && reservationId && !reservation && unavailableReason ? { reservationId, reason: unavailableReason, startsAt: upcoming?.startsAt } : null;
  const requested: RequestedReservation | null = isEnabled && reservationId ? { id: reservationId, isPending: !reservation && !unavailableReason } : null;

  return (
    <ReservationDeployContext.Provider value={value}>
      <UnavailableReservationContext.Provider value={unavailable}>
        <RequestedReservationContext.Provider value={requested}>{children}</RequestedReservationContext.Provider>
      </UnavailableReservationContext.Provider>
    </ReservationDeployContext.Provider>
  );
};

export function useReservationDeploy(): ReservationDeploy | null {
  return useContext(ReservationDeployContext);
}

/** The reservation the URL names when it can't be loaded, null while it loads or when there is none. */
export function useUnavailableReservation(): UnavailableReservation | null {
  return useContext(UnavailableReservationContext);
}

/** The reservation the deploy asks for, with `isPending` while the team's reservations load; null without one or with the flag off. */
export function useRequestedReservation(): RequestedReservation | null {
  return useContext(RequestedReservationContext);
}

/**
 * The reservation id a configure session keeps: the one the URL names, else the one named earlier in the same draft. A session first named
 * without a draft adopts the draft its URL gains next; another draft drops it.
 */
export function retainedReservation(
  retained: RetainedReservation | undefined,
  requestedId: string | undefined,
  draftId: string | undefined
): RetainedReservation | undefined {
  if (requestedId) return retained?.id === requestedId && retained.draftId === draftId ? retained : { id: requestedId, draftId };
  if (!retained || retained.draftId === draftId) return retained;
  return retained.draftId === undefined ? { id: retained.id, draftId } : undefined;
}

/** Picks for the user when exactly one reserved provider can run what the form asks for. */
export function useReservedProviderPick(): ReservedProviderPick | null {
  const deploy = useReservationDeploy();
  const services = useWatch<SdlBuilderFormValuesType, "services">({ name: "services" });
  if (!deploy) return null;

  const request = gpuRequestOf(services ?? []);
  const providers = deploy.providers.map(provider => ({ ...provider, fits: providerFits(provider, request) }));
  const fitting = providers.filter(provider => provider.fits);
  const chosen = fitting.find(provider => provider.address === deploy.chosenAddress);
  const isAutoPicked = !chosen && fitting.length === 1;
  return { providers, picked: chosen ?? (isAutoPicked ? fitting[0] : undefined), request, isAutoPicked, choose: deploy.chooseProvider };
}

export function gpuRequestOf(services: SdlBuilderFormValuesType["services"]): GpuRequest {
  const withGpu = services.filter(service => service.profile?.hasGpu && (service.profile.gpu ?? 0) > 0);
  const choices = withGpu.map(service => service.profile.gpuModels ?? []);
  const serviceModels = choices.map(models => models.map(model => model.name).filter((name): name is string => !!name));
  const serviceVendors = choices.map(models =>
    models.filter(model => !model.name && !!model.vendor && !models.some(named => named.vendor === model.vendor && !!named.name)).map(model => model.vendor)
  );
  return {
    units: withGpu.reduce((sum, service) => sum + (service.profile.gpu ?? 0) * (service.count || 1), 0),
    models: serviceModels.flat(),
    serviceModels,
    serviceVendors
  };
}

/** Authoring a template never deploys, so a template screen gets no reservation even when the URL names one. */
export function requestedReservationIdOf(searchParams: Pick<ReadonlyURLSearchParams, "get"> | null): string | undefined {
  if (searchParams?.get("templateMode")) return undefined;
  return searchParams?.get("reservation") || undefined;
}

function useRequestedReservationId(): string | undefined {
  return requestedReservationIdOf(useSearchParams());
}

function useDraftId(): string | undefined {
  return useSearchParams()?.get("draftId") || undefined;
}
