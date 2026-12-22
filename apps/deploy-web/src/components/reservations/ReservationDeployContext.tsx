"use client";
import type { FC, ReactNode } from "react";
import { createContext, useContext, useState } from "react";
import { useWatch } from "react-hook-form";
import { useSearchParams } from "next/navigation";

import { useFlag } from "@src/hooks/useFlag";
import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";
import { useTeamReservationsQuery } from "@src/queries/useTeamReservationsQuery";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { GpuRequest, ReservedProvider } from "./reservationDeployPreview";
import { mockReservedProviders, providerFits } from "./reservationDeployPreview";
import { hasEnded, useNow } from "./reservationFormat";

export type ReservationDeploy = {
  reservation: TeamReservation;
  providers: ReservedProvider[];
  chosenAddress: string | undefined;
  chooseProvider: (address: string) => void;
};

/** Why the reservation the URL names can't be used, so the deploy goes to the open market. */
export type UnavailableReservation = { reservationId: string; reason: "denied" | "failed" | "not-found" };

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

export const DEPENDENCIES = { useFlag, useTeamReservationsQuery, useRequestedReservationId, useNow };

type Props = { children: ReactNode; dependencies?: typeof DEPENDENCIES };

/** Deploys on the reservation the URL names, else the active team's first active one; keeps it once the configure step drops the param. */
export const ReservationDeployProvider: FC<Props> = ({ children, dependencies: d = DEPENDENCIES }) => {
  const isEnabled = d.useFlag("reservations");
  const requestedId = d.useRequestedReservationId();
  const [reservationId] = useState(requestedId);
  const { data: reservations, isError, isDeniedToRole } = d.useTeamReservationsQuery();
  const now = d.useNow();
  const [chosenAddress, setChosenAddress] = useState<string>();
  const activeReservations = isEnabled ? (reservations ?? []).filter(({ endsAt }) => !hasEnded(endsAt, now)) : [];
  const reservation = activeReservations.find(({ id }) => id === reservationId) ?? activeReservations[0];

  const value = reservation ? { reservation, providers: mockReservedProviders(activeReservations), chosenAddress, chooseProvider: setChosenAddress } : null;
  const unavailableReason = isDeniedToRole ? "denied" : isError ? "failed" : reservations ? "not-found" : undefined;
  const unavailable: UnavailableReservation | null = isEnabled && reservationId && !reservation && unavailableReason ? { reservationId, reason: unavailableReason } : null;

  return (
    <ReservationDeployContext.Provider value={value}>
      <UnavailableReservationContext.Provider value={unavailable}>{children}</UnavailableReservationContext.Provider>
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
  return {
    units: withGpu.reduce((sum, service) => sum + (service.profile.gpu ?? 0) * (service.count || 1), 0),
    models: withGpu.flatMap(service => (service.profile.gpuModels ?? []).map(model => model.name).filter((name): name is string => !!name))
  };
}

function useRequestedReservationId(): string | undefined {
  return useSearchParams()?.get("reservation") ?? undefined;
}
