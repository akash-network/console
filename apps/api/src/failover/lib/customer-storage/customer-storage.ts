import { type SDLInput, yaml } from "@akashnetwork/chain-sdk";

type StorageInput = { attributes?: { persistent?: unknown } };

const LOG_COLLECTOR_SUFFIX = "-log-collector";
const LOG_COLLECTOR_REPOSITORY = "ghcr.io/akash-network/log-collector";

/** A definition that can't be read counts as storing data, so that data is never left behind by mistake. */
export function hasCustomerStorage(sdl: string): boolean {
  try {
    const { services, profiles, deployment } = yaml.raw<SDLInput>(sdl);
    const customerServices = Object.keys(services).filter(name => !isLogCollector(name, services));
    const profileNames = customerServices.flatMap(name => Object.values(deployment[name]).map(({ profile }) => profile));

    return profileNames.some(profile => [profiles.compute[profile].resources.storage].flat().some(isPersistent));
  } catch {
    return true;
  }
}

/** Console adds a collector next to the service it reads, with a volume that only buffers logs. */
function isLogCollector(name: string, services: SDLInput["services"]): boolean {
  const hasServiceToRead = name.endsWith(LOG_COLLECTOR_SUFFIX) && name.slice(0, -LOG_COLLECTOR_SUFFIX.length) in services;

  return hasServiceToRead && services[name].image.split(":")[0] === LOG_COLLECTOR_REPOSITORY;
}

function isPersistent(storage: StorageInput | undefined): boolean {
  return String(storage?.attributes?.persistent) === "true";
}
