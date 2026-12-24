import { createOtelLogger } from "@akashnetwork/logging/otel";
import { QueryTypes, type Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import { ChainIndexerOwnerWalletFreezesService } from "@src/chain-indexer/services/owner-wallet-freezes/chain-indexer-owner-wallet-freezes.service";

const MSG_FREEZE_TYPE_URL = "/akash.hold.v1.MsgFreeze";
/** The indexer keeps the inner messages of a MsgExec only in its encoded data, which names their type URLs. */
const MSG_EXEC_TYPE_URL = "/cosmos.authz.v1beta1.MsgExec";
/** Event types have no index, so the events are read per transaction, since a join lets the planner scan the whole event table instead. */
const WALLET_FROZEN_EVENT_TYPE = "akash.hold.v1.EventPendingWalletAdded";

const logger = createOtelLogger({ context: "OwnerFreezeRepository" });

@singleton()
export class OwnerFreezeRepository {
  readonly #chainDb: Sequelize;
  readonly #chainIndexerDelegation: ChainIndexerDelegationService;
  readonly #chainIndexerOwnerWalletFreezes: ChainIndexerOwnerWalletFreezesService;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    @inject(ChainIndexerDelegationService) chainIndexerDelegation: ChainIndexerDelegationService,
    @inject(ChainIndexerOwnerWalletFreezesService) chainIndexerOwnerWalletFreezes: ChainIndexerOwnerWalletFreezesService
  ) {
    this.#chainDb = chainDb;
    this.#chainIndexerDelegation = chainIndexerDelegation;
    this.#chainIndexerOwnerWalletFreezes = chainIndexerOwnerWalletFreezes;
  }

  async countBetweenHeights(heights: { firstHeight: number; lastHeight: number }): Promise<number> {
    if (this.#chainIndexerDelegation.isEnabled("ownerWalletFreezes")) {
      try {
        return await this.#chainIndexerOwnerWalletFreezes.countBetweenHeights(heights);
      } catch (error) {
        logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "ownerWalletFreezes", error });
        if (this.#chainIndexerDelegation.isChainIndexerOnly("ownerWalletFreezes")) throw error;
      }
    }

    return await this.#countLegacyBetweenHeights(heights);
  }

  /** A wallet freezes only once and upgrade freezes emit their event outside any transaction, so each freeze event of a successful transaction is one wallet frozen by its owner or a grantee. */
  async #countLegacyBetweenHeights({ firstHeight, lastHeight }: { firstHeight: number; lastHeight: number }): Promise<number> {
    const [row] = await this.#chainDb.query<{ count: string }>(
      `/* owner-freeze:countBetweenHeights */
      SELECT COALESCE(SUM(wallet_frozen_event.count), 0) AS count
      FROM (
        SELECT DISTINCT m."txId" AS id
        FROM message m
        WHERE m.height BETWEEN :firstHeight AND :lastHeight
          AND (
            m.type = :freezeType
            OR (m.type = :execType AND position(convert_to(:freezeType, 'UTF8') IN m.data) > 0)
          )
      ) freeze_transaction
      INNER JOIN transaction t ON t.id = freeze_transaction.id
      CROSS JOIN LATERAL (
        SELECT COUNT(*) AS count
        FROM transaction_event e
        WHERE e.tx_id = freeze_transaction.id
          AND e.type = :eventType
      ) wallet_frozen_event
      WHERE NOT t."hasProcessingError"`,
      {
        type: QueryTypes.SELECT,
        replacements: { firstHeight, lastHeight, freezeType: MSG_FREEZE_TYPE_URL, execType: MSG_EXEC_TYPE_URL, eventType: WALLET_FROZEN_EVENT_TYPE }
      }
    );

    return Number(row.count);
  }
}
