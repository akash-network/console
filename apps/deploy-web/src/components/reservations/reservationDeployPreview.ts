import type { TemplateHardware } from "@akashnetwork/http-sdk";

import type { TeamReservation } from "@src/queries/useTeamReservationsQuery";

/** Mocks: deployments don't use the reservation wallet yet, so every reserved GPU shows as free and provider features are made up per address. */
export const PROVIDER_FEATURES = ["GPU interconnect", "Persistent storage", "Confidential compute", "IP endpoints"] as const;

export type ProviderFeature = (typeof PROVIDER_FEATURES)[number];

export type ReservedProvider = { reservationId: string; address: string; gpuModel: string; reserved: number; free: number; features: ProviderFeature[] };

/**
 * `models` lists every model asked for; `serviceModels` holds each GPU service's own list, any one of which it can run on, and `serviceVendors`
 * the vendors it accepts any model of.
 */
export type GpuRequest = { models: string[]; serviceModels: string[][]; serviceVendors: string[][]; units: number };

export type TemplateFit = { tone: "fits" | "substitute" | "short" | "unknown"; label: string };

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

/**
 * The vendor a model name belongs to, from its model family. Undefined when it can't tell, so a request for a vendor
 * never matches a model of unknown make.
 */
export function vendorOfModel(model: string): "nvidia" | "amd" | undefined {
  const core = modelCore(model);
  if (AMD_FAMILY.test(core)) return "amd";
  if (NVIDIA_FAMILY.test(core)) return "nvidia";
  return undefined;
}

/** A provider fits when it can run every GPU service of the request and has enough GPUs free for all of them. */
export function providerFits(provider: Pick<ReservedProvider, "gpuModel" | "free">, request: GpuRequest): boolean {
  if (request.units === 0) return true;
  const vendor = vendorOfModel(provider.gpuModel);
  const isEveryServiceHeld = request.serviceModels.every((models, index) => {
    const vendors = request.serviceVendors[index] ?? [];
    if (models.length === 0 && vendors.length === 0) return true;
    return models.some(model => isSameModel(provider.gpuModel, model)) || (!!vendor && vendors.some(asked => asked.toLowerCase() === vendor));
  });
  return isEveryServiceHeld && provider.free >= request.units;
}

/**
 * How a template fits the reservation, or null when its hardware is unknown. A template lists the models of all its services together, so
 * with more than one it can't tell which service needs which, and says so instead of claiming a fit.
 */
export function templateFit(hardware: TemplateHardware | undefined, providers: Pick<ReservedProvider, "gpuModel" | "free">[]): TemplateFit | null {
  if (!hardware) return null;
  const gpu = hardware.gpu;
  if (!gpu || gpu.units === 0) return { tone: "fits", label: "No GPU needed · runs on any of your providers" };
  if (gpu.models.length > 1) return { tone: "unknown", label: `Asks for ${gpu.models.join(" / ").toUpperCase()} · check the fit in the next step` };
  const vendors = gpu.models.filter(model => GPU_VENDORS.includes(model.toLowerCase()));
  const named = gpu.models.filter(model => !vendors.includes(model));
  const request = { models: named, serviceModels: [named], serviceVendors: [vendors], units: gpu.units };
  const held = providers.find(provider => providerFits(provider, request));
  if (held) return { tone: "fits", label: `Fits your reservation · ${held.free} ${held.gpuModel} free` };
  if (providers.some(provider => provider.free >= gpu.units))
    return { tone: "substitute", label: `Made for ${gpu.models.join(" / ").toUpperCase()} · change the GPU in the next step to use your reservation` };
  return { tone: "short", label: `Needs ${gpu.units} GPUs · more than your reservation has free` };
}

/** A template that accepts any model of a vendor lists the vendor's name among its models. */
const GPU_VENDORS = ["nvidia", "amd"];

const MODEL_QUALIFIER = /^(nvidia|amd|sxm\d*|pcie\d*|nvl|\d+gb)$/;

const AMD_FAMILY = /^(mi\d|instinct|radeon|rx\d|w\d{4})/;

const NVIDIA_FAMILY = /^((gb|gh|h|a|b|l|t|v|p|k)\d|rtx|gtx|quadro|tesla|titan)/;

function modelCore(model: string): string {
  return model
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(token => token && !MODEL_QUALIFIER.test(token))
    .join("");
}
