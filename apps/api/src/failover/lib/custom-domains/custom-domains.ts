import { type SDLInput, yaml } from "@akashnetwork/chain-sdk";

export type CustomDomain = { service: string; domain: string };

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function isHostname(value: string): boolean {
  return HOSTNAME.test(value);
}

/** The domains a definition tells its services to answer to, without anything that is not a plain hostname. */
export function customDomainsOf(sdl: string): CustomDomain[] {
  const found = Object.entries(readServices(sdl)).flatMap(([service, { expose }]) =>
    (expose ?? []).flatMap(({ accept }) => (accept ?? []).map(domain => ({ service, domain: String(domain).trim().toLowerCase() })))
  );

  return found.filter(({ domain }, index) => isHostname(domain) && found.findIndex(other => other.domain === domain) === index);
}

function readServices(sdl: string): SDLInput["services"] {
  try {
    return yaml.raw<SDLInput>(sdl).services ?? {};
  } catch {
    return {};
  }
}
