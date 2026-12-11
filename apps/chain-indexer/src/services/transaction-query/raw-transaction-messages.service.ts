import { fromBase64 } from "@cosmjs/encoding";
import { decodeTxRaw } from "@cosmjs/proto-signing";
import { inject, singleton } from "tsyringe";

import { LoggerService } from "@src/providers/logging.provider";
import { RpcClientPool } from "@src/rpc/rpc-client-pool.service";
import type { RawMessage } from "@src/services/transaction-mapping/raw-message-proto-json";

/** Message bodies the indexer does not store are read back from the chain, so they stay empty once no configured node serves the block. */
@singleton()
export class RawTransactionMessagesService {
  readonly #pool: RpcClientPool;
  readonly #logger: LoggerService;

  constructor(@inject(RpcClientPool) pool: RpcClientPool, @inject(LoggerService) logger: LoggerService) {
    this.#pool = pool;
    this.#logger = logger;
    this.#logger.setContext("RAW_TRANSACTION_MESSAGES");
  }

  async read(height: number, txIndex: number): Promise<RawMessage[] | null> {
    try {
      const { block } = await this.#pool.getBlock(height);
      const rawTransaction = block.data.txs[txIndex];
      return rawTransaction === undefined ? null : decodeTxRaw(fromBase64(rawTransaction)).body.messages;
    } catch (error) {
      this.#logger.warn({ event: "RAW_TRANSACTION_UNAVAILABLE", height, txIndex, error });
      return null;
    }
  }
}
