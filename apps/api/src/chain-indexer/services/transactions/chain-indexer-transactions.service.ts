import { ApiError } from "@akashnetwork/openapi-sdk";
import { inject, singleton } from "tsyringe";

import type { ChainIndexerConfig } from "@src/chain-indexer/config/env.config";
import { sumUaktFee, toLegacyError, toLegacyMessage, toLegacyMessageId } from "@src/chain-indexer/lib/legacy-transaction/legacy-transaction";
import type { ChainIndexerApiClient } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_API_CLIENT } from "@src/chain-indexer/providers/chain-indexer-api.provider";
import { CHAIN_INDEXER_CONFIG } from "@src/chain-indexer/providers/chain-indexer-config.provider";
import type { GetTransactionByHashResponse, ListTransactionsResponse } from "@src/transaction/http-schemas/transaction.schema";

type ChainIndexerTransaction = Awaited<ReturnType<ChainIndexerApiClient["v1"]["getTransaction"]>>["data"];
type ChainIndexerSigner = ChainIndexerTransaction["signers"][number];
type ChainIndexerDetailMessage = ChainIndexerTransaction["messages"][number];

const TRANSACTION_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/** Serves the legacy transaction list and transaction page shapes from chain-indexer. */
@singleton()
export class ChainIndexerTransactionsService {
  readonly #api: ChainIndexerApiClient;
  readonly #config: ChainIndexerConfig;

  constructor(@inject(CHAIN_INDEXER_API_CLIENT) api: ChainIndexerApiClient, @inject(CHAIN_INDEXER_CONFIG) config: ChainIndexerConfig) {
    this.#api = api;
    this.#config = config;
  }

  async getTransactions(limit: number): Promise<ListTransactionsResponse> {
    const { data } = await this.#api.v1.listTransactions({ limit }, { signal: this.#deadline() });
    return data.map(transaction => ({
      height: transaction.height,
      datetime: transaction.datetime,
      hash: transaction.hash,
      isSuccess: transaction.code === 0,
      error: toLegacyError(transaction),
      gasUsed: transaction.gasUsed,
      gasWanted: transaction.gasWanted,
      fee: sumUaktFee(transaction.fee),
      memo: transaction.memo ?? "",
      messages: transaction.messages.map(message => toLegacyMessage(transaction.hash, message))
    }));
  }

  /** The legacy lookup answered "not found" for anything that is not a transaction hash, where chain-indexer rejects it as a bad request. */
  async getTransactionByHash(hash: string): Promise<GetTransactionByHashResponse | null> {
    if (!TRANSACTION_HASH_PATTERN.test(hash)) return null;
    const transaction = await this.#findTransaction(hash);
    if (!transaction) return null;

    return {
      height: transaction.height,
      datetime: transaction.datetime,
      hash: transaction.hash,
      isSuccess: transaction.code === 0,
      multisigThreshold: transaction.signers.find(signer => signer.multisig)?.multisig?.threshold,
      signers: transaction.signers.flatMap(toLegacySigners),
      error: toLegacyError(transaction),
      gasUsed: transaction.gasUsed,
      gasWanted: transaction.gasWanted,
      fee: sumUaktFee(transaction.fee),
      memo: transaction.memo ?? "",
      messages: transaction.messages.map(message => ({
        id: toLegacyMessageId(transaction.hash, message.index),
        type: message.type,
        data: toLegacyData(message.data),
        relatedDeploymentId: toLegacyRelatedDeploymentId(message.relatedDeployment)
      }))
    };
  }

  async #findTransaction(hash: string): Promise<ChainIndexerTransaction | null> {
    try {
      return (await this.#api.v1.getTransaction({ hash }, { signal: this.#deadline() })).data;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  #deadline(): AbortSignal {
    return AbortSignal.timeout(this.#config.CHAIN_INDEXER_REQUEST_TIMEOUT_MS);
  }
}

/** The legacy indexer listed the member accounts of a multisig as its signers, not the multisig account. */
function toLegacySigners(signer: ChainIndexerSigner): string[] {
  if (signer.multisig) return signer.multisig.members;
  return signer.address ? [signer.address] : [];
}

function toLegacyData(data: unknown): GetTransactionByHashResponse["messages"][number]["data"] {
  return typeof data === "object" && data !== null ? (data as GetTransactionByHashResponse["messages"][number]["data"]) : {};
}

/** The legacy value was the deployment's database key, which chain-indexer does not have; the owner and dseq name the same deployment. */
function toLegacyRelatedDeploymentId(relatedDeployment: ChainIndexerDetailMessage["relatedDeployment"]): string | null {
  return relatedDeployment ? `${relatedDeployment.owner}/${relatedDeployment.dseq}` : null;
}
