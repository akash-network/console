import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { APP_CONFIG } from "@src/providers/app-config.provider";

export type SyncLivenessReport = { healthy: true } | { healthy: false; lastProgressAt: Date; stalledForMs: number };

/**
 * Sync makes progress when it commits a block or confirms it is at the tip, so neither a long catch-up nor a quiet
 * chain reads as a stall. Nothing is reported before the sync loop records its first progress, which keeps the
 * api and jobs roles healthy and gives a sync restoring deferred indexes at boot all the time it needs.
 */
@singleton()
export class SyncLiveness {
  readonly #windowMs: number;
  #lastProgressAt: Date | undefined;

  constructor(@inject(APP_CONFIG) config: EnvConfig) {
    this.#windowMs = config.SYNC_LIVENESS_WINDOW_MS;
  }

  recordProgress(now = new Date()): void {
    this.#lastProgressAt = now;
  }

  check(now = new Date()): SyncLivenessReport {
    if (!this.#lastProgressAt) {
      return { healthy: true };
    }
    const stalledForMs = now.getTime() - this.#lastProgressAt.getTime();
    return stalledForMs > this.#windowMs ? { healthy: false, lastProgressAt: this.#lastProgressAt, stalledForMs } : { healthy: true };
  }
}
