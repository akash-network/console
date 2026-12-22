import type { TemplateHardware } from "@akashnetwork/http-sdk";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";

/** Mocks: deployments don't use the reservation wallet yet, so free GPUs, provider features and template fit derive from the real reservations. */
export const PROVIDER_FEATURES = ["GPU interconnect", "Persistent storage", "Confidential compute", "IP endpoints"] as const;

export type ProviderFeature = (typeof PROVIDER_FEATURES)[number];

export type ReservedProvider = { reservationId: string; address: string; gpuModel: string; reserved: number; free: number; features: ProviderFeature[] };

export type ModelCapacity = { gpuModel: string; reserved: number; free: number };

export type GpuRequest = { models: string[]; units: number };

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

export function capacityByModel(providers: ReservedProvider[]): ModelCapacity[] {
  const byModel = new Map<string, ModelCapacity>();
  for (const provider of providers) {
    const current = byModel.get(provider.gpuModel) ?? { gpuModel: provider.gpuModel, reserved: 0, free: 0 };
    byModel.set(provider.gpuModel, { ...current, reserved: current.reserved + provider.reserved, free: current.free + provider.free });
  }
  return [...byModel.values()];
}

export function isSameModel(reservedModel: string, requestedModel: string): boolean {
  const reserved = normalizeModel(reservedModel);
  const requested = normalizeModel(requestedModel);
  return reserved.includes(requested) || requested.includes(reserved);
}

export function providerFits(provider: Pick<ReservedProvider, "gpuModel" | "free">, request: GpuRequest): boolean {
  if (request.units === 0) return true;
  const isModelHeld = request.models.length === 0 || request.models.some(model => isSameModel(provider.gpuModel, model));
  return isModelHeld && provider.free >= request.units;
}

export function templateFit(hardware: TemplateHardware | undefined, capacity: ModelCapacity[]): TemplateFit {
  const gpu = hardware?.gpu;
  if (!gpu || gpu.units === 0) return { tone: "fits", label: "No GPU needed · runs on any of your providers" };
  const held = capacity.find(model => providerFits(model, { models: gpu.models, units: gpu.units }));
  if (held) return { tone: "fits", label: `Fits your reservation · ${held.free} ${held.gpuModel} free` };
  const other = capacity.find(model => model.free >= gpu.units);
  if (other) return { tone: "substitute", label: `Made for ${gpu.models.join(" / ").toUpperCase()} · runs on your ${other.gpuModel} instead` };
  return { tone: "short", label: `Needs ${gpu.units} GPUs · more than your reservation has free` };
}

function normalizeModel(model: string): string {
  return model.toLowerCase().replace(/[^a-z0-9]/g, "");
}
