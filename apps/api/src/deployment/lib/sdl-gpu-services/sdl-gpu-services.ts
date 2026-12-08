import type { SDLInput } from "@akashnetwork/chain-sdk";

export function findGpuServices(sdl: SDLInput | null | undefined, placement: string): string[] {
  const deployment = sdl?.deployment;
  const computeProfiles = sdl?.profiles?.compute;
  if (!deployment || !computeProfiles) return [];

  const services: string[] = [];

  for (const [service, placements] of Object.entries(deployment)) {
    const profileName = placements?.[placement]?.profile;
    if (!profileName) continue;

    const units = computeProfiles[profileName]?.resources?.gpu?.units;
    if (toUnits(units) > 0) services.push(service);
  }

  return services;
}

/** For a caller that cannot tell which placement a lease was bid on, so a service asking for a gpu in any of them counts. */
export function findGpuServicesInAnyPlacement(sdl: SDLInput | null | undefined): string[] {
  const placements = new Set(Object.values(sdl?.deployment ?? {}).flatMap(servicePlacements => Object.keys(servicePlacements ?? {})));

  return [...new Set([...placements].flatMap(placement => findGpuServices(sdl, placement)))];
}

function toUnits(units: unknown): number {
  const value = Number(units);
  return Number.isFinite(value) ? value : 0;
}
