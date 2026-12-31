import type { EnvConfig } from "@src/config/env.config";
import type { OnlineOnOneSide, OnlineSetComparison, OnlineSetTolerance } from "@src/parity/checks/provider-comparison";
import { compareNetworkCapacity, compareOnlineSets, compareProviderDetails, compareUptimes } from "@src/parity/checks/provider-comparison";
import type { LegacyProvider, NormalizedProvider } from "@src/parity/checks/provider-normalizers";
import {
  dedupeByHostUri,
  normalizeInventoryProviders,
  normalizeInventoryUptimes,
  normalizeLegacyProviders,
  normalizeNetworkCapacity
} from "@src/parity/checks/provider-normalizers";
import type { CheckResult, Mismatch, ParityCheck } from "@src/parity/report";
import { skippedCheck } from "@src/parity/report";
import type { Fetch } from "@src/providers/fetch.provider";

export interface ProvidersCheckOptions {
  legacyBaseUrl: string;
  inventoryBaseUrl: string;
  graceMinutes: number;
  onlineSet: OnlineSetTolerance;
  capacityTolerance: number;
  networkTolerance: number;
  uptimeTolerance: number | undefined;
}

export type ProvidersCheckConfig = Pick<
  EnvConfig,
  | "LEGACY_API_BASE_URL"
  | "PARITY_PROVIDER_INVENTORY_BASE_URL"
  | "PARITY_PROVIDER_GRACE_MINUTES"
  | "PARITY_PROVIDER_ONLINE_MAX_DIFF"
  | "PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO"
  | "PARITY_PROVIDER_CAPACITY_TOLERANCE"
  | "PARITY_PROVIDER_NETWORK_TOLERANCE"
  | "PARITY_PROVIDER_UPTIME_TOLERANCE"
>;

/** Keeps the summary and report readable when the online sets drift apart; the counts still say how many providers differ. */
export const LISTED_OWNERS_LIMIT = 20;

interface Part {
  name: string;
  summary: string;
  mismatches: Mismatch[];
}

interface ProviderLists {
  legacy: LegacyProvider[];
  inventory: NormalizedProvider[];
}

/** Compares the off-chain provider data the legacy indexer serves through the legacy Console API with what provider-inventory serves, within tolerances suited to two observers sampling at different times. */
export class ProvidersCheck implements ParityCheck {
  readonly name = "providers";
  readonly #fetch: Fetch;
  readonly #options: ProvidersCheckOptions;
  #providerLists: Promise<ProviderLists> | undefined;

  constructor(fetch: Fetch, options: ProvidersCheckOptions) {
    this.#fetch = fetch;
    this.#options = options;
  }

  async run(): Promise<CheckResult> {
    const parts = [
      await this.#runPart("online-set", () => this.#onlineSet()),
      await this.#runPart("provider-details", () => this.#providerDetails()),
      await this.#runPart("network-capacity", () => this.#networkCapacity()),
      await this.#runPart("uptime", () => this.#uptime())
    ];
    const mismatches = parts.flatMap(part => part.mismatches);
    return {
      name: this.name,
      status: mismatches.length > 0 ? "fail" : "pass",
      summary: parts.map(part => `${part.name}: ${part.summary}`).join("; "),
      mismatches
    };
  }

  /** One unreachable endpoint fails its own part and leaves the other parts' evidence in the report. */
  async #runPart(name: string, part: () => Promise<Part>): Promise<Part> {
    try {
      return await part();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { name, summary: `threw: ${message}`, mismatches: [{ subject: name, expected: "HTTP 200 from both sides", actual: message }] };
    }
  }

  async #onlineSet(): Promise<Part> {
    const name = "online-set";
    const { legacy, inventory } = await this.#getProviderLists();
    const comparison = compareOnlineSets(
      legacy,
      dedupeByHostUri(inventory, new Map(legacy.map(provider => [provider.hostUri, provider.owner]))),
      this.#options.onlineSet
    );
    const differing = [...comparison.legacyOnly, ...comparison.inventoryOnly];
    const summary = describeOnlineSet(comparison);
    if (differing.length <= comparison.allowedDifference) return { name, summary, mismatches: [] };

    return {
      name,
      summary,
      mismatches: [
        { subject: name, expected: `at most ${comparison.allowedDifference} providers online on one side only`, actual: differing.length },
        ...comparison.legacyOnly
          .slice(0, LISTED_OWNERS_LIMIT)
          .map(({ owner, otherSide }) => ({ subject: `${name}.${owner}`, expected: "online", actual: otherSide })),
        ...comparison.inventoryOnly
          .slice(0, LISTED_OWNERS_LIMIT)
          .map(({ owner, otherSide }) => ({ subject: `${name}.${owner}`, expected: otherSide, actual: "online" }))
      ]
    };
  }

  async #providerDetails(): Promise<Part> {
    const name = "provider-details";
    const { legacy, inventory } = await this.#getProviderLists();
    const inventoryOnlineByOwner = new Map(inventory.filter(provider => provider.isOnline).map(provider => [provider.owner, provider]));
    const pairs = legacy.flatMap(provider => {
      const counterpart = provider.isOnline ? inventoryOnlineByOwner.get(provider.owner) : undefined;
      return counterpart ? [{ legacy: provider, inventory: counterpart }] : [];
    });
    if (pairs.length === 0) return { name, summary: "skipped (no provider online on both sides)", mismatches: [] };

    const comparisons = pairs.map(pair => compareProviderDetails(pair.legacy, pair.inventory, this.#options.capacityTolerance));
    const mismatches = comparisons.flatMap(comparison => comparison.mismatches);
    const withoutCapacity = comparisons.filter(comparison => !comparison.capacityCompared).length;
    const summary = agreement(pairs.length, "provider online on both sides", "providers online on both sides", mismatches.length);
    return {
      name,
      summary:
        withoutCapacity === 0
          ? summary
          : `${summary}, capacity not compared for ${withoutCapacity} the legacy API serves no free resources for (Cosmos SDK below v0.45.9)`,
      mismatches
    };
  }

  async #networkCapacity(): Promise<Part> {
    const name = "network-capacity";
    const [legacy, inventory] = await Promise.all([
      this.#getJson(`${this.#options.legacyBaseUrl}/v1/network-capacity`),
      this.#getJson(`${this.#options.inventoryBaseUrl}/v1/network-capacity?graceMinutes=${this.#options.graceMinutes}`)
    ]);
    const legacyCapacity = normalizeNetworkCapacity(legacy);
    const inventoryCapacity = normalizeNetworkCapacity(inventory);
    const mismatches = compareNetworkCapacity(legacyCapacity, inventoryCapacity, this.#options.networkTolerance);
    const providers = `${legacyCapacity.activeProviderCount} legacy and ${inventoryCapacity.activeProviderCount} inventory providers`;
    return {
      name,
      summary:
        mismatches.length === 0
          ? `totals agree over ${providers}`
          : `${mismatches.length} ${plural(mismatches.length, "total differs", "totals differ")} over ${providers}`,
      mismatches
    };
  }

  async #uptime(): Promise<Part> {
    const name = "uptime";
    const { uptimeTolerance, inventoryBaseUrl } = this.#options;
    if (uptimeTolerance === undefined) return { name, summary: "skipped (PARITY_PROVIDER_UPTIME_TOLERANCE is not set)", mismatches: [] };

    const [{ legacy }, inventory] = await Promise.all([this.#getProviderLists(), this.#getJson(`${inventoryBaseUrl}/v1/provider-uptime`)]);
    const { compared, mismatches } = compareUptimes(legacy, normalizeInventoryUptimes(inventory), uptimeTolerance);
    if (compared === 0) return { name, summary: "skipped (no provider with an uptime on both sides)", mismatches: [] };
    return { name, summary: agreement(compared, "provider", "providers", mismatches.length), mismatches };
  }

  /** The parts that read the provider lists share one fetch of each, so they judge the same samples. */
  #getProviderLists(): Promise<ProviderLists> {
    this.#providerLists ??= Promise.all([
      this.#getJson(`${this.#options.legacyBaseUrl}/v1/providers`),
      this.#getJson(`${this.#options.inventoryBaseUrl}/v1/providers`)
    ]).then(([legacy, inventory]) => ({ legacy: normalizeLegacyProviders(legacy), inventory: normalizeInventoryProviders(inventory) }));
    return this.#providerLists;
  }

  async #getJson(url: string): Promise<unknown> {
    const response = await this.#fetch(url, { headers: { accept: "application/json" } });
    if (response.status !== 200) throw new Error(`${url} returned HTTP ${response.status}`);
    return response.json();
  }
}

function describeOnlineSet({ onBoth, legacyOnly, inventoryOnly, allowedDifference }: OnlineSetComparison): string {
  const counts = `${onBoth.length} online on both, ${legacyOnly.length} legacy only, ${inventoryOnly.length} inventory only (at most ${allowedDifference} allowed)`;
  const lists = [listOwners("legacy only", legacyOnly), listOwners("inventory only", inventoryOnly)].filter(list => list !== undefined);
  return lists.length === 0 ? counts : `${counts}; ${lists.join("; ")}`;
}

function listOwners(label: string, providers: OnlineOnOneSide[]): string | undefined {
  if (providers.length === 0) return undefined;
  const listed = providers.slice(0, LISTED_OWNERS_LIMIT).map(({ owner, otherSide }) => `${owner} (${otherSide})`);
  const more = providers.length - listed.length;
  return `${label}: ${listed.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function agreement(count: number, singular: string, pluralNoun: string, differences: number): string {
  const noun = plural(count, singular, pluralNoun);
  if (differences === 0) return `${count} ${noun} ${plural(count, "agrees", "agree")}`;
  return `${count} ${noun} compared, ${differences} ${plural(differences, "difference", "differences")}`;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

export function createProvidersCheck(fetch: Fetch, config: ProvidersCheckConfig): ParityCheck {
  if (!config.LEGACY_API_BASE_URL || !config.PARITY_PROVIDER_INVENTORY_BASE_URL) {
    return skippedCheck("providers", "LEGACY_API_BASE_URL and PARITY_PROVIDER_INVENTORY_BASE_URL are not both set");
  }
  return new ProvidersCheck(fetch, {
    legacyBaseUrl: config.LEGACY_API_BASE_URL,
    inventoryBaseUrl: config.PARITY_PROVIDER_INVENTORY_BASE_URL,
    graceMinutes: config.PARITY_PROVIDER_GRACE_MINUTES,
    onlineSet: { maxCount: config.PARITY_PROVIDER_ONLINE_MAX_DIFF, maxRatio: config.PARITY_PROVIDER_ONLINE_MAX_DIFF_RATIO },
    capacityTolerance: config.PARITY_PROVIDER_CAPACITY_TOLERANCE,
    networkTolerance: config.PARITY_PROVIDER_NETWORK_TOLERANCE,
    uptimeTolerance: config.PARITY_PROVIDER_UPTIME_TOLERANCE
  });
}
