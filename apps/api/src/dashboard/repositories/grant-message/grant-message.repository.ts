import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { QueryTypes, type Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { ChainIndexerGrantMessagesService } from "@src/chain-indexer/services/grant-messages/chain-indexer-grant-messages.service";

export interface GrantMessage {
  height: number;
  grantedAt: Date;
  data: Uint8Array;
}

const MSG_GRANT_TYPE_URL = `/${MsgGrant.$type}`;

const logger = createOtelLogger({ context: "GrantMessageRepository" });

@singleton()
export class GrantMessageRepository {
  readonly #chainDb: Sequelize;
  readonly #chainIndexerDelegation: ChainIndexerDelegationService;
  readonly #chainIndexerGrantMessages: ChainIndexerGrantMessagesService;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    @inject(ChainIndexerDelegationService) chainIndexerDelegation: ChainIndexerDelegationService,
    @inject(ChainIndexerGrantMessagesService) chainIndexerGrantMessages: ChainIndexerGrantMessagesService
  ) {
    this.#chainDb = chainDb;
    this.#chainIndexerDelegation = chainIndexerDelegation;
    this.#chainIndexerGrantMessages = chainIndexerGrantMessages;
  }

  async findFirstHeightOf(address: string): Promise<number | undefined> {
    return await this.#fromChainIndexerOr(
      () => this.#chainIndexerGrantMessages.findFirstHeightOf(address),
      () => this.#findLegacyFirstHeightOf(address)
    );
  }

  async #findLegacyFirstHeightOf(address: string): Promise<number | undefined> {
    const [row] = await this.#chainDb.query<{ height: number | null }>(
      `/* grant-message:firstHeightOf */ SELECT MIN(height) AS height FROM "addressReference" WHERE address = :address`,
      { type: QueryTypes.SELECT, replacements: { address } }
    );

    return row?.height ?? undefined;
  }

  /** Returns the grants of every granter, oldest first: the index stores no sender for a grant, so the caller keeps the granter it wants. */
  async findBetweenHeights(heights: { firstHeight: number; lastHeight: number }): Promise<GrantMessage[]> {
    return await this.#fromChainIndexerOr(
      () => this.#chainIndexerGrantMessages.findBetweenHeights(heights),
      () => this.#findLegacyBetweenHeights(heights)
    );
  }

  async #findLegacyBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight: number }): Promise<GrantMessage[]> {
    return await this.#chainDb.query<GrantMessage>(
      `/* grant-message:betweenHeights */
      SELECT m.height, b.datetime AS "grantedAt", m.data
      FROM message m
      INNER JOIN transaction t ON t.id = m."txId"
      INNER JOIN block b ON b.height = m.height
      WHERE m.height >= :firstHeight
        AND m.height <= :lastHeight
        AND m.type = :type
        AND NOT t."hasProcessingError"
      ORDER BY m.height, t.index, m.index`,
      { type: QueryTypes.SELECT, replacements: { firstHeight, lastHeight, type: MSG_GRANT_TYPE_URL } }
    );
  }

  /** On the legacy chain database a chain-indexer outage falls back to it instead of failing the backfill; under `CHAIN_DB_SOURCE=chain-indexer` it fails the backfill. */
  async #fromChainIndexerOr<T>(readChainIndexer: () => Promise<T>, readLegacy: () => Promise<T>): Promise<T> {
    if (this.#chainIndexerDelegation.isEnabled("grantMessages")) {
      try {
        return await readChainIndexer();
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "grantMessages", error });
        if (this.#chainIndexerDelegation.isChainIndexerOnly("grantMessages")) throw error;
      }
    }

    return await readLegacy();
  }
}
