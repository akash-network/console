import { useProvidersByAddresses } from "@src/queries/useProvidersQuery";
import type { ApiProviderList } from "@src/types/provider";
import { reservedProviderName } from "./reservationFormat";

export const DEPENDENCIES = { useProvidersByAddresses };

export type ReservedProviderLookup = { name: (address: string) => string; provider: (address: string) => ApiProviderList | undefined };

/** Names the reserved providers by their host instead of their address, once the provider list answers; the address until then. */
export function useReservedProviderNames(addresses: readonly string[], dependencies: typeof DEPENDENCIES = DEPENDENCIES): ReservedProviderLookup {
  const { data: providers } = dependencies.useProvidersByAddresses(addresses, { enabled: addresses.length > 0 });
  const provider = (address: string) => providers.find(candidate => candidate.owner === address);
  return { name: address => reservedProviderName(provider(address), address), provider };
}
