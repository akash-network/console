import createError from "http-errors";
import { inject, singleton } from "tsyringe";

import { FundingControlsDatabase } from "@src/providers/funding-controls-database.provider";
import { LoggerService } from "@src/providers/logging.provider";
import { SignedTransactionRepository } from "@src/repositories/signed-transaction/signed-transaction.repository";
import { AppConfigService } from "@src/services/app-config/app-config.service";

/** The signer's own list of what it signed, so a transaction a wallet made on chain without it can be told apart from its own. */
@singleton()
export class SignedTransactionService {
  constructor(
    @inject(FundingControlsDatabase) private readonly database: FundingControlsDatabase,
    @inject(SignedTransactionRepository) private readonly repository: SignedTransactionRepository,
    @inject(AppConfigService) private readonly config: AppConfigService,
    @inject(LoggerService) private readonly logger: LoggerService
  ) {
    this.logger.setContext(SignedTransactionService.name);
  }

  async record(txHash: string, signerAddress: string): Promise<void> {
    if (!this.database.isConfigured) return;

    await this.repository.record(txHash, signerAddress);
  }

  async findUnrecorded(txHashes: readonly string[]): Promise<string[]> {
    if (!this.database.isConfigured) {
      throw createError(501, "This signer keeps no record of the transactions it signs");
    }

    const recorded = new Set(await this.repository.findRecorded(txHashes));
    await this.#forgetExpired();

    return txHashes.filter(txHash => !recorded.has(txHash));
  }

  async #forgetExpired(): Promise<void> {
    try {
      await this.repository.deleteSignedBefore(this.config.get("SIGNED_TRANSACTION_RETENTION_DAYS"));
    } catch (error) {
      this.logger.error({ event: "SIGNED_TRANSACTIONS_NOT_PRUNED", error });
    }
  }
}
