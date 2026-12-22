import type { LoggerService } from "@akashnetwork/logging";
import { inject, singleton } from "tsyringe";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { FeatureFlagValue } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";

@singleton()
export class ProviderInventoryDelegationService {
  readonly #featureFlagsService: FeatureFlagsService;
  readonly #logger: LoggerService;

  constructor(featureFlagsService: FeatureFlagsService, @inject(LOGGER_FACTORY) createLogger: CreateLogger) {
    this.#featureFlagsService = featureFlagsService;
    this.#logger = createLogger({ context: ProviderInventoryDelegationService.name });
  }

  async read<T>({
    flag,
    route,
    fromProviderInventory,
    fromLegacy
  }: {
    flag: FeatureFlagValue;
    route: string;
    fromProviderInventory: () => Promise<T>;
    fromLegacy: () => Promise<T>;
  }): Promise<T> {
    if (!this.#featureFlagsService.isEnabled(flag)) {
      return await fromLegacy();
    }

    try {
      return await fromProviderInventory();
    } catch (error) {
      this.#logger.warn({ event: "PROVIDER_INVENTORY_DELEGATION_FAILED", route, error });
      return await fromLegacy();
    }
  }
}
