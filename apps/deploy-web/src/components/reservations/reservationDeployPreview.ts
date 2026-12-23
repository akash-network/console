import type { TemplateHardware } from "@akashnetwork/http-sdk";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";

/** Mocks: deployments don't use the reservation wallet yet, so every reserved GPU shows as free and provider features are made up per address. */
export const PROVIDER_FEATURES = ["GPU interconnect", "Persistent storage", "Confidential compute", "IP endpoints"] as const;

export type ProviderFeature = (typeof PROVIDER_FEATURES)[number];

export type ReservedProvider = { reservationId: string; address: string; gpuModel: string; reserved: number; free: number; features: ProviderFeature[] };

/** `models` lists every model asked for; `serviceModels` holds each GPU service's own list, any one of which it can run on. */
export type GpuRequest = { models: string[]; serviceModels: string[][]; units: number };

export type TemplateFit = { tone: "fits" | "substitute" | "short"; label: string };

type Reservation = Pick<TeamReservation, "id" | "providerAddress" | "gpuModel" | "gpuCount">;

export function mockReservedProviders(reservations: Reservation[]): ReservedProvider[] {
  return reservations.map(reservation => ({
    reservationId: reservation.id,
    address: reservation.providerAddress,
    gpuModel: reservation.gpuModel,
    reserved: reservation.gpuCount,
    free: reservation.gpuCount,
    features: providerFeatures(reservation.providerAddress)
  }));
}

/** Every provider lacks one feature, picked by its address, so the preview shows a disabled option. */
export function providerFeatures(address: string): ProviderFeature[] {
  const seed = [...address].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const lacking = PROVIDER_FEATURES[seed % PROVIDER_FEATURES.length];
  return PROVIDER_FEATURES.filter(feature => feature !== lacking);
}

/** Compares the model itself: vendor names, form factors and memory sizes are ignored, so `NVIDIA H100 SXM` is `h100` but `GB300` is not `B300`. */
export function isSameModel(reservedModel: string, requestedModel: string): boolean {
  const reserved = modelCore(reservedModel);
  return reserved !== "" && reserved === modelCore(requestedModel);
}

/** A provider fits when it can run every GPU service of the request and has enough GPUs free for all of them. */
export function providerFits(provider: Pick<ReservedProvider, "gpuModel" | "free">, request: GpuRequest): boolean {
  if (request.units === 0) return true;
  const isEveryServiceHeld = request.serviceModels.every(models => models.length === 0 || models.some(model => isSameModel(provider.gpuModel, model)));
  return isEveryServiceHeld && provider.free >= request.units;
}

export function templateFit(hardware: TemplateHardware | undefined, providers: Pick<ReservedProvider, "gpuModel" | "free">[]): TemplateFit {
  const gpu = hardware?.gpu;
  if (!gpu || gpu.units === 0) return { tone: "fits", label: "No GPU needed · runs on any of your providers" };
  const request = { models: gpu.models, serviceModels: [gpu.models], units: gpu.units };
  const held = providers.find(provider => providerFits(provider, request));
  if (held) return { tone: "fits", label: `Fits your reservation · ${held.free} ${held.gpuModel} free` };
  const other = providers.find(provider => provider.free >= gpu.units);
  if (other) return { tone: "substitute", label: `Made for ${gpu.models.join(" / ").toUpperCase()} · runs on your ${other.gpuModel} instead` };
  return { tone: "short", label: `Needs ${gpu.units} GPUs · more than your reservation has free` };
}

const MODEL_QUALIFIER = /^(nvidia|amd|sxm\d*|pcie\d*|nvl|\d+gb)$/;

function modelCore(model: string): string {
  return model
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(token => token && !MODEL_QUALIFIER.test(token))
    .join("");
}
