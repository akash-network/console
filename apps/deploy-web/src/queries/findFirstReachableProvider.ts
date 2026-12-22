import type { ApiProviderList } from "@src/types/provider";

/** Capped rather than unbounded because every probe in a batch goes through the provider proxy. */
export const PROVIDER_PROBE_CONCURRENCY = 5;

type Probe = (provider: ApiProviderList) => Promise<unknown>;

/** A candidate that answers `probe`, or null when none does: the quickest of its batch, or with `preferListOrder` the earliest listed one. */
export async function findFirstReachableProvider(
  providers: ApiProviderList[],
  probe: Probe,
  { preferListOrder = false }: { preferListOrder?: boolean } = {}
): Promise<ApiProviderList | null> {
  const findInBatch = preferListOrder ? findEarliestListed : findQuickest;
  for (let start = 0; start < providers.length; start += PROVIDER_PROBE_CONCURRENCY) {
    const found = await findInBatch(providers.slice(start, start + PROVIDER_PROBE_CONCURRENCY), probe);
    if (found) return found;
  }
  return null;
}

async function findQuickest(batch: ApiProviderList[], probe: Probe): Promise<ApiProviderList | null> {
  try {
    return await Promise.any(
      batch.map(async provider => {
        await probe(provider);
        return provider;
      })
    );
  } catch {
    return null;
  }
}

async function findEarliestListed(batch: ApiProviderList[], probe: Probe): Promise<ApiProviderList | null> {
  const answers = batch.map(async provider => {
    try {
      await probe(provider);
      return provider;
    } catch {
      return null;
    }
  });
  for (const answer of answers) {
    const provider = await answer;
    if (provider) return provider;
  }
  return null;
}
