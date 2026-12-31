import { readFile } from "node:fs/promises";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import type { BalanceSnapshot } from "@src/genesis/balance-snapshot";
import { balanceSnapshotHeightOf, parseBalanceSnapshot } from "@src/genesis/balance-snapshot";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import { LoggerService } from "@src/providers/logging.provider";

@singleton()
export class BalanceSnapshotSource {
  readonly #config: EnvConfig;
  readonly #logger: LoggerService;

  constructor(@inject(APP_CONFIG) config: EnvConfig, @inject(LoggerService) logger: LoggerService) {
    this.#config = config;
    this.#logger = logger;
    this.#logger.setContext("BALANCE_SNAPSHOT_SOURCE");
  }

  /** Resolves to null on a network whose chain emitted coin events from its first block, which needs no snapshot. */
  async read(chainId: string): Promise<BalanceSnapshot | null> {
    const height = balanceSnapshotHeightOf(this.#config.NETWORK);
    if (height === null) {
      return null;
    }

    const path = this.#config.BALANCE_SNAPSHOT_FILE;
    if (!path) {
      throw new Error(
        `BALANCE_SNAPSHOT_FILE is required to seed balances on ${this.#config.NETWORK}: the chain emitted no coin events before height ${height}, so the ledger starts from the chain's balances at that height`
      );
    }

    const raw = await readFile(path);
    this.#logger.info({ event: "BALANCE_SNAPSHOT_FILE_READ", path, bytes: raw.byteLength });
    const snapshot = parseBalanceSnapshot(JSON.parse(raw.toString("utf8")));

    if (snapshot.chainId !== chainId) {
      throw new Error(`Balance snapshot chain_id "${snapshot.chainId}" does not match the genesis chain_id "${chainId}"`);
    }
    if (snapshot.height !== height) {
      throw new Error(`Balance snapshot is for height ${snapshot.height}, but ${this.#config.NETWORK} needs the balances at height ${height}`);
    }

    return snapshot;
  }
}
