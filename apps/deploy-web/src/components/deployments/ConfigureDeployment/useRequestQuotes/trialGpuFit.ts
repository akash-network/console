import type { ServiceType } from "@src/types";
import type { GpuVendor, TrialGpuAvailability } from "@src/types/gpu";
import { isTrialBlockedGpuModel, isTrialBlockedGpuSelection } from "@src/utils/deploymentData/v1beta3";
import { defaultGpuModel } from "@src/utils/sdl/data";
import { gpuModelDisplayName } from "../ConfigurationPane/GpuCard/gpuSummary";

type GpuModel = NonNullable<ServiceType["profile"]["gpuModels"]>[number];

type TrialGpuSplit = { allowed: GpuModel[]; blocked: GpuModel[] };

export type TrialGpuBlockSummary = {
  /** `vendor/model` keys as the blocklist writes them, with `any` standing for an entry that names no model. */
  excludedModels: string[];
  needsSwitch: boolean;
};

const MAX_NAMED_FREE_TRIAL_GPUS = 5;

const ANY_MODEL_KEY = "any";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

/** Most free units first, so the first entry is the GPU a switched service has the best chance of a bid on; undefined while availability is unknown. */
export function listFreeTrialGpus(
  availability: readonly TrialGpuAvailability[] | undefined,
  blockedModels: readonly string[]
): TrialGpuAvailability[] | undefined {
  return availability
    ?.filter(gpu => gpu.freeUnits > 0 && !isTrialBlockedGpuModel(gpu.vendor, gpu.model, blockedModels))
    .sort((left, right) => right.freeUnits - left.freeUnits || left.vendor.localeCompare(right.vendor) || left.model.localeCompare(right.model));
}

export function nameTrialGpu(gpu: TrialGpuAvailability, catalog: GpuVendor[] | undefined): string {
  return gpuModelDisplayName(gpu.vendor, gpu.model, catalog);
}

/** Keeps only the GPU models a trial may use and gives a service left with none the switch target; undefined when a service needs one and there is none. */
export function moveServicesToTrialGpus(
  services: ServiceType[],
  switchTarget: TrialGpuAvailability | undefined,
  blockedModels: readonly string[]
): ServiceType[] | undefined {
  const splits = services.map(service => splitTrialGpuModels(service, blockedModels));
  if (!switchTarget && splits.some(hasOnlyBlockedModels)) return undefined;
  return services.map((service, index) => {
    const { allowed, blocked } = splits[index];
    if (blocked.length === 0) return service;
    const gpuModels = switchTarget && allowed.length === 0 ? [{ ...defaultGpuModel, vendor: switchTarget.vendor, name: switchTarget.model }] : allowed;
    return { ...service, profile: { ...service.profile, gpuModels } };
  });
}

export function summarizeTrialGpuBlocks(services: ServiceType[], blockedModels: readonly string[]): TrialGpuBlockSummary {
  const splits = services.map(service => splitTrialGpuModels(service, blockedModels));
  const excludedModels = splits.flatMap(({ blocked }) => blocked.map(model => `${model.vendor}/${model.name || ANY_MODEL_KEY}`.toLowerCase()));
  return { excludedModels: [...new Set(excludedModels)], needsSwitch: splits.some(hasOnlyBlockedModels) };
}

/** Ends with the GPUs the trial covers right now, so the block names where the user can go and not only what was refused. */
export function describeTrialGpuBlocks(services: ServiceType[], freeTrialGpuNames: string[] | undefined, blockedModels: readonly string[]): string[] {
  const serviceBlocks = services.flatMap(service => {
    const { allowed, blocked } = splitTrialGpuModels(service, blockedModels);
    if (blocked.length === 0) return [];
    const labels = [...new Set(blocked.map(labelGpuModel))];
    const blockedGpus = `${listFormat.format(labels)}, which the free trial doesn't allow`;
    return allowed.length > 0
      ? [`Service "${service.title}" also accepts ${blockedGpus}. Remove ${labels.length > 1 ? "them" : "it"} from its GPU models.`]
      : [`Service "${service.title}" asks for ${blockedGpus}.`];
  });
  return serviceBlocks.length > 0 ? [...serviceBlocks, describeFreeTrialGpus(freeTrialGpuNames)] : [];
}

function describeFreeTrialGpus(names: string[] | undefined): string {
  if (!names) return "Couldn't check which GPUs your free trial covers right now. Choose another GPU model, or add credits.";
  if (names.length === 0) return "No GPU your free trial covers has free capacity right now. Try again later, or add credits.";
  const unnamedCount = names.length - MAX_NAMED_FREE_TRIAL_GPUS;
  const listed = unnamedCount > 0 ? [...names.slice(0, MAX_NAMED_FREE_TRIAL_GPUS), `${unnamedCount} more`] : names;
  return `Free trial GPUs with free capacity right now: ${listFormat.format(listed)}.`;
}

function hasOnlyBlockedModels({ allowed, blocked }: TrialGpuSplit): boolean {
  return blocked.length > 0 && allowed.length === 0;
}

function splitTrialGpuModels(service: ServiceType, blockedModels: readonly string[]): TrialGpuSplit {
  const models = service.profile.hasGpu ? service.profile.gpuModels ?? [] : [];
  const isBlocked = (model: GpuModel) => isTrialBlockedGpuSelection(model.vendor, model.name, blockedModels);
  return { allowed: models.filter(model => !isBlocked(model)), blocked: models.filter(isBlocked) };
}

function labelGpuModel({ vendor, name }: GpuModel): string {
  return name ? `${vendor.toUpperCase()} ${name.toUpperCase()}` : `any ${vendor.toUpperCase()} GPU`;
}
