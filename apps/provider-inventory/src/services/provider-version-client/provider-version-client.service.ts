import semver from "semver";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import type { ProviderFetch } from "@src/lib/provider-fetch/provider-fetch";
import type { EnvConfig } from "@src/providers/app-config.provider";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { PROVIDER_FETCH } from "@src/providers/provider-fetch.provider";
import type { ProviderVersions } from "@src/types/provider-enrichment";

const versionResponseSchema = z.object({
  akash: z.object({
    version: z.string().optional(),
    cosmosSdkVersion: z.string().optional(),
    cosmos_sdk_version: z.string().optional()
  })
});

@singleton()
export class ProviderVersionClient {
  readonly #fetchProvider: ProviderFetch;
  readonly #config: EnvConfig;

  constructor(@inject(PROVIDER_FETCH) fetchProvider: ProviderFetch, @inject(APP_CONFIG) config: EnvConfig) {
    this.#fetchProvider = fetchProvider;
    this.#config = config;
  }

  async getVersions(hostUri: string): Promise<ProviderVersions> {
    const response = await this.#fetchProvider(`${hostUri}/version`, {
      signal: AbortSignal.timeout(this.#config.PROVIDER_ENRICHMENT_REQUEST_TIMEOUT_MS)
    });

    if (!response.ok) {
      throw new Error(`Provider version request failed with status code ${response.status}`);
    }

    const { akash } = versionResponseSchema.parse(await response.json());

    return {
      akashVersion: semver.valid(akash.version),
      cosmosSdkVersion: semver.valid(akash.cosmosSdkVersion ?? akash.cosmos_sdk_version)
    };
  }
}
