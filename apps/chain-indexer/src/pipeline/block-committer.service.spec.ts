import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AkashWriter } from "@src/akash/akash-writer.service";
import type { NetworkBlockDelta } from "@src/akash/network-delta";
import type { ProviderWriter } from "@src/akash/provider-writer.service";
import type { ActMigrationSegment, ActMigrationService } from "@src/bme/act-migration.service";
import type { BmeSupplyWriter } from "@src/bme/bme-supply-writer.service";
import type { BmeWriter } from "@src/bme/bme-writer.service";
import type { EnvConfig } from "@src/config/env.config";
import type { BulkInserter, BulkInsertOptions } from "@src/db/bulk-inserter.service";
import { AccountTxs, Blocks, IndexerState, MessageDeadLetters, Messages, MessageTypes, Transactions } from "@src/db/schema";
import type { EventsWriter } from "@src/events/events-writer.service";
import type { GovWriter } from "@src/gov/gov-writer.service";
import type { NetworkStatsWriter } from "@src/network/network-stats-writer.service";
import type { AccountInterner } from "@src/pipeline/balance/account-interner.service";
import type { BalanceWriter } from "@src/pipeline/balance/balance-writer.service";
import { BlockCommitterService } from "@src/pipeline/block-committer.service";
import type { DecodedBlock, DecodedEvent, DecodedTransaction, MessageDecodeFailure } from "@src/pipeline/decoded-block";
import type { ReplayableModule } from "@src/pipeline/modules";
import { REPLAY_HANDOFF_LOCK_KEY } from "@src/pipeline/modules";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";
import type { BlockSignaturesRow, BlockSignaturesWriter } from "@src/signatures/block-signatures-writer.service";
import type { SinkWriter } from "@src/sink/sink-writer.service";
import type { StakeChangeWriter } from "@src/staking/stake-change-writer.service";
import type { StakingUnbondingWriter } from "@src/staking/staking-unbonding-writer.service";
import type { ValidatorPowerWriter } from "@src/staking/validator-power-writer.service";

const NO_GOV_CHANGES = { proposals: [], votes: [], deposits: [], statusUpdates: [], votingStarts: [] };
const MSG_EXEC = "/cosmos.authz.v1beta1.MsgExec";
const MSG_SEND = "/cosmos.bank.v1beta1.MsgSend";
const MSG_DELETE_PROVIDER = "/akash.provider.v1beta4.MsgDeleteProvider";
const SIGNATURES_ROW: BlockSignaturesRow = { height: 9, signedValidatorIds: [1], nilValidatorIds: [], missedValidatorIds: [2], unidentifiedMissedCount: 0 };
const BALANCE_WRITE = Symbol("balance_write");
const MAINNET_BALANCE_SNAPSHOT_HEIGHT = 5_629_650;
const ACT_MIGRATION_APPLY = Symbol("act_migration_apply");
const HANDOFF_LOCK = Symbol("handoff_lock");

describe(BlockCommitterService.name, () => {
  it("reuses ids of message types that already exist instead of inserting them", async () => {
    const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

    await committer.commit(buildBlock([MSG_SEND]));

    expect(insertedRows.filter(call => call.table === MessageTypes)).toEqual([]);
    expect(insertedRows.find(call => call.table === Messages)?.rows).toEqual([expect.objectContaining({ typeId: 7 })]);
  });

  it("inserts only the message types missing from the database and caches returned ids", async () => {
    const { committer, insertedRows } = setup({
      selectResults: [[{ id: 7, type: MSG_SEND }]],
      insertReturning: [{ id: 8, type: "/akash.deployment.v1beta4.MsgCreateDeployment" }]
    });

    await committer.commit(buildBlock([MSG_SEND, "/akash.deployment.v1beta4.MsgCreateDeployment"]));

    const messageTypeInserts = insertedRows.filter(call => call.table === MessageTypes);
    expect(messageTypeInserts).toEqual([{ table: MessageTypes, rows: [{ type: "/akash.deployment.v1beta4.MsgCreateDeployment" }] }]);
    expect(insertedRows.find(call => call.table === Messages)?.rows).toEqual([expect.objectContaining({ typeId: 7 }), expect.objectContaining({ typeId: 8 })]);
  });

  it("resolves ids inserted concurrently by another process via a follow-up select", async () => {
    const { committer, insertedRows } = setup({
      selectResults: [[], [{ id: 9, type: MSG_SEND }]],
      insertReturning: []
    });

    await committer.commit(buildBlock([MSG_SEND]));

    expect(insertedRows.find(call => call.table === Messages)?.rows).toEqual([expect.objectContaining({ typeId: 9 })]);
  });

  it("writes each transaction's explorer metadata with its row", async () => {
    const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
    const metadata = {
      feePayer: "akash1payer",
      feeGranter: "akash1granter",
      memo: "hello",
      timeoutHeight: "99",
      signers: [{ address: "akash1signer", sequence: "4" }],
      codespace: "sdk",
      errorLog: "insufficient funds"
    };

    await committer.commit(buildBlock([MSG_SEND], 10, { metadata: { code: 5, ...metadata } }));

    expect(insertedRows.find(call => call.table === Transactions)?.rows).toEqual([expect.objectContaining({ height: 10, index: 0, code: 5, ...metadata })]);
  });

  it("advances the sync stream checkpoint when committing a single block", async () => {
    const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

    await committer.commit(buildBlock([MSG_SEND]));

    expect(insertedRows.find(call => call.table === IndexerState)?.rows).toEqual(expect.objectContaining({ stream: "sync", lastHeight: 10 }));
  });

  describe("commitBatch", () => {
    it("commits all blocks and advances the given stream checkpoint to the batch's last height", async () => {
      const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)], { stream: "backfill:10-12" });

      expect(insertedRows.find(call => call.table === Blocks)?.rows).toHaveLength(3);
      expect(insertedRows.find(call => call.table === IndexerState)?.rows).toEqual(expect.objectContaining({ stream: "backfill:10-12", lastHeight: 12 }));
    });

    it("throws on a non-contiguous batch before writing anything", async () => {
      const { committer, insertedRows } = setup();

      await expect(committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 12)], { stream: "backfill:10-12" })).rejects.toThrow(
        "Non-contiguous batch: expected height 11 at position 1, got 12"
      );
      expect(insertedRows).toEqual([]);
    });

    it("does nothing for an empty batch", async () => {
      const { committer, insertedRows } = setup();

      await committer.commitBatch([], { stream: "backfill:10-12" });

      expect(insertedRows).toEqual([]);
    });

    it("only ever moves the checkpoint forward on conflict, so concurrent writers cannot regress it", async () => {
      const { committer, conflictUpdates } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commitBatch([buildBlock([MSG_SEND], 10)], { stream: "backfill:10-10" });

      const checkpointSet = conflictUpdates.find(call => call.table === IndexerState)?.config.set as { lastHeight: SQL };
      expect(new PgDialect().sqlToQuery(checkpointSet.lastHeight).sql).toBe('GREATEST("indexer_state"."last_height", EXCLUDED.last_height)');
    });

    it("bulk-inserts a large message set as one statement within the transaction", async () => {
      const { committer, bulkInserts } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const manyMessages = Array.from({ length: 2_001 }, () => MSG_SEND);

      await committer.commitBatch([buildBlock(manyMessages, 10)], { stream: "backfill:10-10" });

      const messageInserts = bulkInserts.filter(call => call.table === Messages);
      expect(messageInserts).toHaveLength(1);
      expect(messageInserts[0].rows).toHaveLength(2_001);
    });
  });

  describe("ACT migration", () => {
    it("commits each migration segment separately and applies the segment's step before its checkpoint", async () => {
      const { committer, actMigration, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const blocks = [buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];
      const observations = { lastAktUsdPrice: null };
      const segments: ActMigrationSegment[] = [
        {
          blocks: blocks.slice(0, 2),
          step: { kind: "upgrade", height: 11, bankTotals: { burnedUakt: 0n, burnedUsdc: 0n, mintedUact: 0n }, validatable: true },
          observations
        },
        { blocks: blocks.slice(2), step: null, observations }
      ];
      actMigration.segment.mockResolvedValue(segments);
      const outcome = { upgradeApplied: true, queueRemaining: 3, drained: false };
      actMigration.applySegment.mockImplementation(async (_tx, segment) => {
        insertedRows.push({ table: ACT_MIGRATION_APPLY, rows: [] });
        return segment.step ? outcome : null;
      });

      await committer.commitBatch(blocks, { stream: "backfill:10-12" });

      const checkpointRows = insertedRows.filter(call => call.table === IndexerState);
      expect(checkpointRows.map(call => call.rows)).toEqual([expect.objectContaining({ lastHeight: 11 }), expect.objectContaining({ lastHeight: 12 })]);
      const applyIndex = insertedRows.findIndex(call => call.table === ACT_MIGRATION_APPLY);
      const firstCheckpointIndex = insertedRows.findIndex(call => call.table === IndexerState);
      expect(applyIndex).toBeGreaterThan(-1);
      expect(applyIndex).toBeLessThan(firstCheckpointIndex);
      expect(actMigration.applySegment).toHaveBeenCalledTimes(2);
      expect(actMigration.markCommitted).toHaveBeenNthCalledWith(1, segments[0], outcome);
      expect(actMigration.markCommitted).toHaveBeenNthCalledWith(2, segments[1], null);
    });
  });

  describe("network aggregates after an ACT conversion", () => {
    it("resyncs the active side right after a segment whose conversion step ran", async () => {
      const { committer, actMigration, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const block = buildBlock([MSG_SEND], 11);
      const step = { kind: "upgrade" as const, height: 11, bankTotals: { burnedUakt: 0n, burnedUsdc: 0n, mintedUact: 0n }, validatable: true };
      actMigration.segment.mockResolvedValue([{ blocks: [block], step, observations: { lastAktUsdPrice: null } }]);
      actMigration.applySegment.mockResolvedValue({ upgradeApplied: true });

      await committer.commitBatch([block], { stream: "backfill:11-11" });

      expect(networkStatsWriter.resyncActive).toHaveBeenCalledTimes(1);
      expect(networkStatsWriter.resyncActive.mock.invocationCallOrder[0]).toBeGreaterThan(actMigration.applySegment.mock.invocationCallOrder[0]);
      expect(networkStatsWriter.resyncActive.mock.invocationCallOrder[0]).toBeGreaterThan(networkStatsWriter.write.mock.invocationCallOrder[0]);
    });

    it("leaves the aggregates to the deltas when no conversion step ran", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10));

      expect(networkStatsWriter.write).toHaveBeenCalled();
      expect(networkStatsWriter.resyncActive).not.toHaveBeenCalled();
    });
  });

  describe("dead letters", () => {
    const UNKNOWN_TYPE = "/akash.unknown.v1.MsgMystery";

    it("dead-letters messages whose body failed to decode and reports them loudly", async () => {
      const { committer, insertedRows, logger } = setup({
        selectResults: [[{ id: 7, type: MSG_SEND }]],
        insertReturning: [{ id: 8, type: UNKNOWN_TYPE }],
        messagesWithNullBody: [{ height: 10, txIndex: 0, index: 1 }]
      });
      const failure = { raw: new Uint8Array([1, 2, 3]), error: "Unregistered type url: /akash.unknown.v1.MsgMystery" };

      await committer.commit(buildBlock([MSG_SEND, { typeUrl: UNKNOWN_TYPE, decodeFailure: failure }]));

      expect(insertedRows.find(call => call.table === MessageDeadLetters)?.rows).toEqual([
        { height: 10, txIndex: 0, index: 1, typeId: 8, raw: Buffer.from([1, 2, 3]), error: failure.error }
      ]);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith({
        event: "MESSAGES_DEAD_LETTERED",
        stream: "sync",
        count: 1,
        byType: { [UNKNOWN_TYPE]: 1 },
        fromHeight: 10,
        toHeight: 10
      });
    });

    it("does not re-insert a dead letter when another writer already populated the body", async () => {
      const { committer, insertedRows, logger } = setup({
        selectResults: [[{ id: 7, type: MSG_SEND }]],
        insertReturning: [{ id: 8, type: UNKNOWN_TYPE }],
        messagesWithNullBody: []
      });
      const failure = { raw: new Uint8Array([1, 2, 3]), error: "Unregistered type url: /akash.unknown.v1.MsgMystery" };

      await committer.commit(buildBlock([MSG_SEND, { typeUrl: UNKNOWN_TYPE, decodeFailure: failure }]));

      expect(insertedRows.find(call => call.table === MessageDeadLetters)).toBeUndefined();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("dead-letters only the messages whose body is still null when the batch is mixed", async () => {
      const { committer, insertedRows, logger } = setup({
        selectResults: [[{ id: 7, type: MSG_SEND }]],
        insertReturning: [{ id: 8, type: UNKNOWN_TYPE }],
        messagesWithNullBody: [{ height: 10, txIndex: 0, index: 2 }]
      });
      const healed = { raw: new Uint8Array([1]), error: "Unregistered type url: /akash.unknown.v1.MsgMystery" };
      const stillUnknown = { raw: new Uint8Array([2]), error: "Unregistered type url: /akash.unknown.v1.MsgMystery" };

      await committer.commit(buildBlock([MSG_SEND, { typeUrl: UNKNOWN_TYPE, decodeFailure: healed }, { typeUrl: UNKNOWN_TYPE, decodeFailure: stillUnknown }]));

      expect(insertedRows.find(call => call.table === MessageDeadLetters)?.rows).toEqual([
        { height: 10, txIndex: 0, index: 2, typeId: 8, raw: Buffer.from([2]), error: stillUnknown.error }
      ]);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ event: "MESSAGES_DEAD_LETTERED", count: 1, byType: { [UNKNOWN_TYPE]: 1 } }));
    });

    it("clears the batch's height range of dead letters so a clean replay heals them", async () => {
      const { committer, insertedRows, deletions, logger } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)], { stream: "backfill:10-12" });

      const deletion = deletions.find(call => call.table === MessageDeadLetters);
      const rendered = new PgDialect().sqlToQuery(deletion?.where as SQL);
      expect(rendered.sql).toBe('"cosmos"."message_dead_letters"."height" between $1 and $2');
      expect(rendered.params).toEqual([10, 12]);
      expect(insertedRows.find(call => call.table === MessageDeadLetters)).toBeUndefined();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("heals null message bodies on conflict without touching decoded ones", async () => {
      const { committer, bulkInserts } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND]));

      const messagesInsert = bulkInserts.find(call => call.table === Messages);
      expect(new PgDialect().sqlToQuery(messagesInsert?.options?.onConflict as SQL).sql).toBe(
        'ON CONFLICT (height, tx_index, index) DO UPDATE SET body = excluded.body WHERE "cosmos"."messages"."body" IS NULL AND excluded.body IS NOT NULL'
      );
    });
  });

  describe("balance ledger and activity log", () => {
    it("writes balances then the activity log inside the transaction, after messages and before the checkpoint", async () => {
      const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10, { signerAddresses: ["akash1signer"], events: [transfer("akash1signer", "akash1b", "1uakt")] }));

      const order = insertedRows.map(call => call.table);
      expect(order.indexOf(Messages)).toBeLessThan(order.indexOf(BALANCE_WRITE));
      expect(order.indexOf(BALANCE_WRITE)).toBeLessThan(order.indexOf(AccountTxs));
      expect(order.indexOf(AccountTxs)).toBeLessThan(order.indexOf(IndexerState));
    });

    it("passes balance intents with interned account ids to the balance writer", async () => {
      const { committer, balanceWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10, { events: [coinSpent("akash1a", "100uakt")] }));

      expect(balanceWriter.write.mock.calls[0][1]).toEqual([
        expect.objectContaining({ accountId: 1, counterpartyAccountId: null, denom: "uakt", delta: -100n, height: 10 })
      ]);
    });

    it("leaves out the movements of the balance snapshot's block and of every earlier one, which the snapshot already holds", async () => {
      const { committer, balanceWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], network: "mainnet" });

      await committer.commitBatch(
        [
          buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT - 1, { events: [coinSpent("akash1a", "40uakt")] }),
          buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT, { events: [coinSpent("akash1a", "30uakt")] }),
          buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT + 1, { events: [coinSpent("akash1a", "5uakt")] })
        ],
        { stream: "backfill:1-6000000" }
      );

      expect(balanceWriter.write.mock.calls[0][1]).toEqual([expect.objectContaining({ delta: -5n, height: MAINNET_BALANCE_SNAPSHOT_HEIGHT + 1 })]);
    });

    it("keeps the movements of every block on a network without a balance snapshot", async () => {
      const { committer, balanceWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], network: "sandbox" });

      await committer.commitBatch(
        [
          buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT, { events: [coinSpent("akash1a", "30uakt")] }),
          buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT + 1, { events: [coinSpent("akash1a", "5uakt")] })
        ],
        { stream: "backfill:1-6000000" }
      );

      expect(balanceWriter.write.mock.calls[0][1]).toEqual([
        expect.objectContaining({ delta: -30n, height: MAINNET_BALANCE_SNAPSHOT_HEIGHT }),
        expect.objectContaining({ delta: -5n, height: MAINNET_BALANCE_SNAPSHOT_HEIGHT + 1 })
      ]);
    });

    it("still logs the activity of a block the balance snapshot covers", async () => {
      const { committer, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], network: "mainnet" });

      await committer.commit(
        buildBlock([MSG_SEND], MAINNET_BALANCE_SNAPSHOT_HEIGHT, { signerAddresses: ["akash1signer"], events: [coinSpent("akash1a", "30uakt")] })
      );

      expect(insertedRows.filter(call => call.table === AccountTxs).flatMap(call => call.rows)).not.toEqual([]);
    });

    it("interns signers, spenders, receivers and counterparties in one pass", async () => {
      const { committer, interner } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(
        buildBlock([MSG_SEND], 10, {
          signerAddresses: ["akash1signer"],
          events: [coinSpent("akash1a", "1uakt"), coinReceived("akash1b", "1uakt"), transfer("akash1a", "akash1b", "1uakt")]
        })
      );

      const interned = new Set([...interner.resolve.mock.calls[0][0]]);
      expect(interned).toEqual(new Set(["akash1a", "akash1b", "akash1signer"]));
    });
  });

  describe("governance", () => {
    it("hands the governance writer the changes of the batch's blocks and interned account ids inside the transaction", async () => {
      const { committer, insertedRows, govWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10, { signerAddresses: ["akash1voter"] }));

      expect(govWriter.write).toHaveBeenCalledWith(expect.anything(), [NO_GOV_CHANGES], expect.any(Map));
      const accountIds = govWriter.write.mock.calls[0][2];
      expect(accountIds.get("akash1voter")).toBeDefined();
      const order = insertedRows.map(call => call.table);
      expect(order.indexOf(AccountTxs)).toBeLessThan(order.indexOf(IndexerState));
    });

    it("interns the account whose vote someone else sent through authz", async () => {
      const { committer, govWriter } = setup({ selectResults: [[{ id: 7, type: MSG_EXEC }]] });
      const block = buildBlock([MSG_EXEC], 10, { signerAddresses: ["akash1hot"] });
      block.transactions[0].messages[0].body = {
        msgs: [{ typeUrl: "/cosmos.gov.v1.MsgVote", decoded: { proposalId: "7", voter: "akash1validator", option: 1 } }]
      };

      await committer.commit(block);

      expect(govWriter.write.mock.calls[0][2].get("akash1validator")).toBeDefined();
    });

    it("hands the akash writer the derived changes and interns the addresses they reference", async () => {
      const { committer, akashWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(
        buildBlock([MSG_SEND], 10, {
          events: [{ type: "akash.deployment.v1.EventDeploymentClosed", attributes: { id: '{"owner":"akash1owner","dseq":"42"}' } }]
        })
      );

      expect(akashWriter.write).toHaveBeenCalledWith(
        expect.anything(),
        [expect.objectContaining({ height: 10, changes: [expect.objectContaining({ kind: "deploymentClosedEvent" })] })],
        expect.any(Map)
      );
      const accountIds = akashWriter.write.mock.calls[0][2];
      expect(accountIds.get("akash1owner")).toBeDefined();
    });

    it("hands the provider writer the same derived changes and account ids as the akash writer", async () => {
      const { committer, akashWriter, providerWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(
        buildBlock([MSG_SEND], 10, {
          events: [{ type: "akash.deployment.v1.EventDeploymentClosed", attributes: { id: '{"owner":"akash1owner","dseq":"42"}' } }]
        })
      );

      expect(providerWriter.write).toHaveBeenCalledWith(expect.anything(), akashWriter.write.mock.calls[0][1], akashWriter.write.mock.calls[0][2]);
    });

    it("hands the bme writer the derived changes and interns the record parties", async () => {
      const { committer, bmeWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(
        buildBlock([MSG_SEND], 10, {
          events: [
            {
              type: "akash.bme.v1.EventLedgerRecordExecuted",
              attributes: {
                id: '{"denom":"uakt","to_denom":"uact","source":"bme","height":9,"sequence":1}',
                burned_from: '"akash1bmeburner"',
                minted_to: '"akash1bmeminter"',
                minted: '{"coin":{"denom":"uact","amount":"100"},"price":"1.000000000000000000"}'
              }
            }
          ]
        })
      );

      expect(bmeWriter.write).toHaveBeenCalledWith(
        expect.anything(),
        [expect.objectContaining({ height: 10, changes: [expect.objectContaining({ kind: "ledgerRecordExecuted" })] })],
        expect.any(Map)
      );
      const accountIds = bmeWriter.write.mock.calls[0][2];
      expect(accountIds.get("akash1bmeburner")).toBeDefined();
      expect(accountIds.get("akash1bmeminter")).toBeDefined();
    });

    it("hands the bme supply writer one delta per block that moved the supply, after the bme writer", async () => {
      const { committer, bmeWriter, bmeSupplyWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const vaultFunded = {
        type: "akash.bme.v1.EventVaultFunded",
        attributes: { new_vault_balance: '{"denom":"uakt","amount":"300"}' }
      };

      await committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11, { blockEvents: [vaultFunded] })], { stream: "sync" });

      expect(bmeSupplyWriter.write).toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ height: 11, vaultUaktReported: 300n })]);
      expect(bmeSupplyWriter.write.mock.invocationCallOrder[0]).toBeGreaterThan(bmeWriter.write.mock.invocationCallOrder[0]);
    });

    it("derives a block's supply delta from the ledger records of that same block", async () => {
      const { committer, bmeSupplyWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const executed = (sequence: number, amount: string) => ({
        type: "akash.bme.v1.EventLedgerRecordExecuted",
        attributes: {
          id: `{"denom":"uakt","to_denom":"uact","source":"bme","height":9,"sequence":${sequence}}`,
          burned_from: '"akash1bmeburner"',
          minted_to: '"akash1bmeminter"',
          minted: `{"coin":{"denom":"uact","amount":"${amount}"},"price":"1.000000000000000000"}`
        }
      });

      await committer.commitBatch(
        [buildBlock([MSG_SEND], 10, { blockEvents: [executed(1, "100")] }), buildBlock([MSG_SEND], 11, { blockEvents: [executed(2, "7")] })],
        { stream: "sync" }
      );

      expect(bmeSupplyWriter.write).toHaveBeenCalledWith(expect.anything(), [
        expect.objectContaining({ height: 10, uactMinted: 100n }),
        expect.objectContaining({ height: 11, uactMinted: 7n })
      ]);
    });

    it("hands the sink writer every block's sink changes with the transfer owners interned", async () => {
      const { committer, sinkWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const transferCreated = {
        type: "akash.sink.v1.EventTransferCreated",
        attributes: {
          id: '{"owner":"akash1sinkowner","height":"11","sequence":"1"}',
          recipient: '"CA7haEbmqKYBY7XtQLQzhDYHH1fNrf7Gop3Xshq7Qa8v"',
          amount: '{"denom":"uakt","amount":"10000000"}'
        }
      };

      await committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11, { events: [transferCreated] })], { stream: "sync" });

      expect(sinkWriter.write).toHaveBeenCalledWith(
        expect.anything(),
        [
          { height: 10, totals: null, transferChanges: [], warnings: [] },
          expect.objectContaining({ height: 11, transferChanges: [expect.objectContaining({ kind: "created", owner: "akash1sinkowner" })] })
        ],
        expect.any(Map)
      );
      expect(sinkWriter.write.mock.calls[0][2].get("akash1sinkowner")).toBeDefined();
    });

    it("leaves the sink tables to a sink replay and writes only them for its batches", async () => {
      const underReplay = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["sink"] });
      const replaying = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      const result = await underReplay.committer.commit(buildBlock([MSG_SEND]));
      await replaying.committer.commitBatch([buildBlock([MSG_SEND])], { stream: "replay:sink", modules: new Set(["sink"]) });

      expect(result.modulesSkipped).toEqual(["sink"]);
      expect(underReplay.sinkWriter.write).not.toHaveBeenCalled();
      expect(underReplay.bmeWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.sinkWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.bmeWriter.write).not.toHaveBeenCalled();
    });

    it("hands the unbonding writer every block's unbondings with the delegators interned", async () => {
      const { committer, stakingUnbondingWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const unbond = {
        type: "unbond",
        attributes: { validator: "akashvaloper1validator", delegator: "akash1unbonder", amount: "70uakt", completion_time: "2026-12-04T14:50:09Z" }
      };

      await committer.commitBatch([buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11, { events: [unbond] })], { stream: "sync" });

      expect(stakingUnbondingWriter.write).toHaveBeenCalledWith(
        expect.anything(),
        [
          { height: 10, unbondings: [], warnings: [] },
          expect.objectContaining({ height: 11, unbondings: [expect.objectContaining({ type: "unbond", delegator: "akash1unbonder", amount: "70" })] })
        ],
        expect.any(Map)
      );
      expect(stakingUnbondingWriter.write.mock.calls[0][2].get("akash1unbonder")).toBeDefined();
    });

    it("leaves the unbonding log, the stake changes and the voting powers to a staking replay and writes only them for its batches", async () => {
      const underReplay = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["staking"] });
      const replaying = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      const result = await underReplay.committer.commit(buildBlock([MSG_SEND]));
      await replaying.committer.commitBatch([buildBlock([MSG_SEND])], { stream: "replay:staking", modules: new Set(["staking"]) });

      expect(result.modulesSkipped).toEqual(["staking"]);
      expect(underReplay.stakingUnbondingWriter.write).not.toHaveBeenCalled();
      expect(underReplay.stakeChangeWriter.write).not.toHaveBeenCalled();
      expect(underReplay.validatorPowerWriter.write).not.toHaveBeenCalled();
      expect(underReplay.sinkWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.stakingUnbondingWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.stakeChangeWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.validatorPowerWriter.write).toHaveBeenCalledTimes(1);
      expect(replaying.sinkWriter.write).not.toHaveBeenCalled();
    });

    it("hands the stake change writer every block's movements with the delegator and the validator interned", async () => {
      const { committer, stakeChangeWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const block = buildBlock([MSG_SEND], 11);
      const delegation = {
        delegatorAddress: "akash1staker",
        validatorAddress: "akashvaloper1dq9wvqemmpvanmwsdttajsn4hmtx5zk7cgw7cz",
        amount: { denom: "uakt", amount: "70" }
      };
      Object.assign(block.transactions[0].messages[0], { typeUrl: "/cosmos.staking.v1beta1.MsgDelegate", body: delegation });

      await committer.commitBatch([buildBlock([MSG_SEND], 10), block], { stream: "sync" });

      const [, changes, accountIds] = stakeChangeWriter.write.mock.calls[0];
      expect(changes).toEqual([
        { height: 10, changes: [] },
        { height: 11, changes: [expect.objectContaining({ type: "delegate", delegator: "akash1staker", amount: "70" })] }
      ]);
      expect(accountIds.get("akash1staker")).toBeDefined();
      expect(accountIds.get("akash1dq9wvqemmpvanmwsdttajsn4hmtx5zk7j2qcgg")).toBeDefined();
    });

    it("hands the validator power writer the power each validator ended the batch's days with", async () => {
      const { committer, validatorPowerWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const blocks = [10, 11].map(height => ({ ...buildBlock([MSG_SEND], height), validatorPowers: [{ hexAddress: "AA", power: height * 100 }] }));

      await committer.commitBatch(blocks, { stream: "sync" });

      expect(validatorPowerWriter.write).toHaveBeenCalledWith(expect.anything(), [{ hexAddress: "AA", day: "2026-08-11", power: 1100, height: 11 }]);
    });

    it("hands the network stats writer the batch blocks and the akash writer's deltas", async () => {
      const { committer, akashWriter, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const deltas = [mock<NetworkBlockDelta>({ height: 10 })];
      akashWriter.write.mockResolvedValue({ networkDeltas: deltas });

      const block = buildBlock([MSG_SEND], 10);
      await committer.commit(block);

      expect(networkStatsWriter.write).toHaveBeenCalledWith(expect.anything(), [block], deltas, { providerCountFrozen: false, providersChanged: false });
    });

    it("tells the network stats writer when the batch changed a provider", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 8, type: MSG_DELETE_PROVIDER }]] });
      const block = buildBlock([MSG_DELETE_PROVIDER], 10);
      block.transactions[0].messages[0].body = { owner: "akash1provider" };

      await committer.commit(block);

      expect(networkStatsWriter.write).toHaveBeenCalledWith(expect.anything(), [block], [], { providerCountFrozen: false, providersChanged: true });
    });

    it("tells the network stats writer about a provider change in any block of the batch", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 8, type: MSG_DELETE_PROVIDER }]] });
      const changed = buildBlock([MSG_DELETE_PROVIDER], 11);
      changed.transactions[0].messages[0].body = { owner: "akash1provider" };

      await committer.commitBatch([buildBlock([MSG_SEND], 10), changed], { stream: "sync" });

      expect(networkStatsWriter.write).toHaveBeenCalledWith(expect.anything(), expect.anything(), [], { providerCountFrozen: false, providersChanged: true });
    });

    it("writes the providers before the network stats count them", async () => {
      const { committer, providerWriter, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10));

      expect(providerWriter.write.mock.invocationCallOrder[0]).toBeLessThan(networkStatsWriter.write.mock.invocationCallOrder[0]);
    });
  });

  describe("module replay coordination", () => {
    it("takes the handoff lock before writing anything in a full commit", async () => {
      const { committer, executed, insertedRows } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND]));

      expect(renderSql(executed[0]).sql).toBe(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`);
      const order = insertedRows.map(call => call.table);
      expect(order.indexOf(HANDOFF_LOCK)).toBeLessThan(order.indexOf(Blocks));
    });

    it("skips the writers of modules under replay and reports them", async () => {
      const { committer, providerWriter, bmeWriter, bmeSupplyWriter, akashWriter, balanceWriter, govWriter, networkStatsWriter } = setup({
        selectResults: [[{ id: 7, type: MSG_SEND }]],
        replayMarkers: ["provider", "bme"]
      });

      const result = await committer.commit(buildBlock([MSG_SEND], 10, { signerAddresses: ["akash1signer"] }));

      expect(result.modulesSkipped).toEqual(["bme", "provider"]);
      expect(providerWriter.write).not.toHaveBeenCalled();
      expect(bmeWriter.write).not.toHaveBeenCalled();
      expect(bmeSupplyWriter.write).not.toHaveBeenCalled();
      expect(akashWriter.write).toHaveBeenCalledTimes(1);
      expect(balanceWriter.write).toHaveBeenCalledTimes(1);
      expect(govWriter.write).toHaveBeenCalledTimes(1);
      expect(networkStatsWriter.write).toHaveBeenCalledTimes(1);
    });

    it("interns the batch's event types and writes its events with them", async () => {
      const { committer, eventsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const block = buildBlock([MSG_SEND]);

      await committer.commit(block);

      expect(eventsWriter.internTypes).toHaveBeenCalledWith([block]);
      expect(eventsWriter.write).toHaveBeenCalledWith(expect.anything(), [block], new Map([["transfer", 3]]));
    });

    it("leaves the events to the replay while the events module is under replay", async () => {
      const { committer, eventsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["events"] });

      const result = await committer.commit(buildBlock([MSG_SEND]));

      expect(result.modulesSkipped).toEqual(["events"]);
      expect(eventsWriter.write).not.toHaveBeenCalled();
    });

    it("writes only the events for an events replay stream", async () => {
      const { committer, eventsWriter, govWriter, insertedRows } = setup({ selectResults: [] });

      await committer.commitBatch([buildBlock([MSG_SEND])], { stream: "replay:events", modules: new Set(["events"]) });

      expect(eventsWriter.internTypes).toHaveBeenCalledTimes(1);
      expect(eventsWriter.write).toHaveBeenCalledTimes(1);
      expect(govWriter.write).not.toHaveBeenCalled();
      expect(insertedRows.map(call => call.table)).toEqual([IndexerState]);
    });

    it("prepares the batch's commit signatures before the transaction and writes them inside it", async () => {
      const { committer, signaturesWriter, operations } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const block = buildBlock([MSG_SEND]);
      signaturesWriter.prepare.mockImplementation(async () => {
        operations.push("prepare-signatures");
        return [SIGNATURES_ROW];
      });

      await committer.commit(block);

      expect(signaturesWriter.prepare).toHaveBeenCalledWith([block]);
      expect(signaturesWriter.write).toHaveBeenCalledWith(expect.anything(), [SIGNATURES_ROW]);
      expect(operations.indexOf("prepare-signatures")).toBeLessThan(operations.indexOf("begin"));
    });

    it("leaves the commit signatures to the replay while the signatures module is under replay", async () => {
      const { committer, signaturesWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["signatures"] });

      const result = await committer.commit(buildBlock([MSG_SEND]));

      expect(result.modulesSkipped).toEqual(["signatures"]);
      expect(signaturesWriter.write).not.toHaveBeenCalled();
    });

    it("writes only the commit signatures for a signatures replay stream", async () => {
      const { committer, signaturesWriter, eventsWriter, insertedRows } = setup({ selectResults: [] });
      signaturesWriter.prepare.mockResolvedValue([SIGNATURES_ROW]);

      await committer.commitBatch([buildBlock([MSG_SEND])], { stream: "replay:signatures", modules: new Set(["signatures"]) });

      expect(signaturesWriter.write).toHaveBeenCalledWith(expect.anything(), [SIGNATURES_ROW]);
      expect(eventsWriter.write).not.toHaveBeenCalled();
      expect(insertedRows.map(call => call.table)).toEqual([IndexerState]);
    });

    it("prepares no commit signatures for a replay of another module", async () => {
      const { committer, signaturesWriter } = setup({ selectResults: [] });

      await committer.commitBatch([buildBlock([MSG_SEND])], { stream: "replay:gov", modules: new Set(["gov"]) });

      expect(signaturesWriter.prepare).not.toHaveBeenCalled();
      expect(signaturesWriter.write).not.toHaveBeenCalled();
    });

    it("skips the network aggregates and the act migration together with the akash module", async () => {
      const { committer, actMigration, akashWriter, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["akash"] });

      await committer.commit(buildBlock([MSG_SEND]));

      expect(akashWriter.write).not.toHaveBeenCalled();
      expect(networkStatsWriter.write).not.toHaveBeenCalled();
      expect(actMigration.segment).not.toHaveBeenCalled();
      expect(actMigration.applySegment).not.toHaveBeenCalled();
    });

    it("forgets the carried provider count when it writes providers while the akash module is under replay", async () => {
      const { committer, providerWriter, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["akash"] });

      await committer.commit(buildBlock([MSG_SEND]));

      expect(providerWriter.write).toHaveBeenCalledTimes(1);
      expect(networkStatsWriter.forgetProviderCount).toHaveBeenCalledTimes(1);
    });

    it("keeps the carried provider count when neither the providers nor the aggregates are written", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["akash", "provider"] });

      await committer.commit(buildBlock([MSG_SEND]));

      expect(networkStatsWriter.forgetProviderCount).not.toHaveBeenCalled();
    });

    it("keeps the carried provider count when the aggregates are written with the providers", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND]));

      expect(networkStatsWriter.forgetProviderCount).not.toHaveBeenCalled();
    });

    it("commits only the selected module for a replay stream and leaves the core tables and other modules alone", async () => {
      const { committer, insertedRows, govWriter, balanceWriter, akashWriter, providerWriter, bmeWriter, eventsWriter, interner } = setup({
        selectResults: [[{ id: 7, type: MSG_SEND }]]
      });

      const result = await committer.commitBatch([buildBlock([MSG_SEND], 10, { signerAddresses: ["akash1voter"] })], {
        stream: "replay:gov",
        modules: new Set(["gov"])
      });

      expect(eventsWriter.internTypes).not.toHaveBeenCalled();
      expect(eventsWriter.write).not.toHaveBeenCalled();

      expect(govWriter.write).toHaveBeenCalledTimes(1);
      expect(interner.resolve).toHaveBeenCalledTimes(1);
      expect(balanceWriter.write).not.toHaveBeenCalled();
      expect(akashWriter.write).not.toHaveBeenCalled();
      expect(providerWriter.write).not.toHaveBeenCalled();
      expect(bmeWriter.write).not.toHaveBeenCalled();
      expect(insertedRows.map(call => call.table)).toEqual([IndexerState]);
      expect(insertedRows[0].rows).toEqual(expect.objectContaining({ stream: "replay:gov", lastHeight: 10 }));
      expect(result).toEqual({ modulesSkipped: [] });
    });

    it("reports no skipped modules and opens no transaction for an empty batch", async () => {
      const { committer, operations } = setup();

      const result = await committer.commitBatch([], { stream: "replay:gov", modules: new Set(["gov"]) });

      expect(result).toEqual({ modulesSkipped: [] });
      expect(operations).toEqual([]);
    });

    it("commits a replay batch without the handoff lock and leaves its marker in place", async () => {
      const { committer, executed, deletions } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], syncCheckpoint: 10 });

      await committer.commitBatch([buildBlock([MSG_SEND], 10)], { stream: "replay:gov", modules: new Set(["gov"]) });

      expect(executed).toEqual([]);
      expect(deletions).toEqual([]);
    });

    it("advances the replay marker with every act migration segment of a replay batch", async () => {
      const { committer, actMigration, insertedRows, operations } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });
      const blocks = [buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];
      actMigration.segment.mockResolvedValue(migrationSegments(blocks, 2));

      await committer.commitBatch(blocks, { stream: "replay:akash", modules: new Set(["akash"]) });

      expect(insertedRows.filter(call => call.table === IndexerState).map(call => call.rows)).toEqual([
        expect.objectContaining({ lastHeight: 11 }),
        expect.objectContaining({ lastHeight: 12 })
      ]);
      expect(operations).toEqual(["begin", "commit", "mark-committed", "begin", "commit", "mark-committed"]);
    });

    it("freezes the network provider count while the provider module is under replay", async () => {
      const { committer, networkStatsWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers: ["provider"] });

      await committer.commitBatch([buildBlock([MSG_SEND], 10)], { stream: "sync" });

      expect(networkStatsWriter.write).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), {
        providerCountFrozen: true,
        providersChanged: false
      });
    });

    it("plans later full commits with the replay markers the last one read under the handoff lock", async () => {
      const { committer, replayMarkerReads, operations } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commit(buildBlock([MSG_SEND], 10));
      await committer.commit(buildBlock([MSG_SEND], 11));

      expect(replayMarkerReads).toEqual(["base", "transaction", "transaction"]);
      expect(operations.filter(operation => operation === "mark-committed")).toHaveLength(2);
    });

    it("retries a full commit planned while a replay of the akash module had just finished", async () => {
      const replayMarkers: ReplayableModule[] = ["akash"];
      const { committer, actMigration, akashWriter } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]], replayMarkers });
      await committer.commit(buildBlock([MSG_SEND], 10));
      replayMarkers.length = 0;

      await expect(committer.commit(buildBlock([MSG_SEND], 11))).rejects.toThrow("Module replay handoff raced the commit of 11-11; retrying");
      await committer.commit(buildBlock([MSG_SEND], 11));

      expect(actMigration.segment).toHaveBeenCalledTimes(1);
      expect(akashWriter.write).toHaveBeenCalledTimes(1);
    });

    it("leaves the plan to the locked read for replay batches", async () => {
      const { committer, replayMarkerReads } = setup({ selectResults: [[{ id: 7, type: MSG_SEND }]] });

      await committer.commitBatch([buildBlock([MSG_SEND], 10)], { stream: "replay:gov", modules: new Set(["gov"]) });
      await committer.commit(buildBlock([MSG_SEND], 11));

      expect(replayMarkerReads).toEqual(["base", "transaction"]);
    });
  });

  describe("handoff tail", () => {
    it("stores a fresh provider count before removing a provider replay's marker", async () => {
      const { committer, networkStatsWriter, operations } = setup({ syncCheckpoint: 20 });
      networkStatsWriter.refreshProviderCount.mockImplementation(async () => {
        operations.push("refresh-provider-count");
      });

      await committer.commitHandoffTail({ stream: "replay:provider", modules: new Set(["provider"]), nextHeight: 21, maxBlocks: 5, loadBlocks: vi.fn() });

      expect(operations).toEqual(["begin", "allow-idle", "lock", "read-sync", "refresh-provider-count", "delete-marker", "commit"]);
    });

    it("leaves the provider count alone when the replay is of another module", async () => {
      const { committer, networkStatsWriter } = setup({ syncCheckpoint: 20 });

      await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 21, maxBlocks: 5, loadBlocks: vi.fn() });

      expect(networkStatsWriter.refreshProviderCount).not.toHaveBeenCalled();
    });

    it("removes the marker without loading blocks when the replay already stands at the sync checkpoint", async () => {
      const { committer, deletions, operations } = setup({ syncCheckpoint: 20 });
      const loadBlocks = vi.fn();

      const result = await committer.commitHandoffTail({ stream: "replay:bme", modules: new Set(["bme"]), nextHeight: 21, maxBlocks: 5, loadBlocks });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 20 });
      expect(loadBlocks).not.toHaveBeenCalled();
      expect(deletions.map(deletion => [deletion.table, renderSql(deletion.where).params])).toEqual([[IndexerState, ["replay:bme"]]]);
      expect(operations).toEqual(["begin", "allow-idle", "lock", "read-sync", "delete-marker", "commit"]);
    });

    it("loads the blocks up to the sync checkpoint under the lock and writes only the replayed module", async () => {
      const { committer, executed, insertedRows, deletions, operations, govWriter, balanceWriter, akashWriter, providerWriter, bmeWriter, actMigration } =
        setup({
          syncCheckpoint: 12
        });
      const blocks = [buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];
      const loadBlocks = vi.fn(async () => {
        operations.push("load");
        return blocks;
      });

      const result = await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 5, loadBlocks });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
      expect(loadBlocks).toHaveBeenCalledExactlyOnceWith(11, 12);
      expect(renderSql(executed[0]).sql).toBe(`SELECT pg_advisory_xact_lock(${REPLAY_HANDOFF_LOCK_KEY})`);
      expect(operations).toEqual(["begin", "allow-idle", "lock", "read-sync", "load", "delete-marker", "commit"]);
      expect(govWriter.write).toHaveBeenCalledExactlyOnceWith(expect.anything(), [NO_GOV_CHANGES, NO_GOV_CHANGES], expect.anything());
      expect(balanceWriter.write).not.toHaveBeenCalled();
      expect(akashWriter.write).not.toHaveBeenCalled();
      expect(providerWriter.write).not.toHaveBeenCalled();
      expect(bmeWriter.write).not.toHaveBeenCalled();
      expect(actMigration.segment).not.toHaveBeenCalled();
      expect(actMigration.markCommitted).not.toHaveBeenCalled();
      expect(insertedRows.map(call => call.table)).toEqual([HANDOFF_LOCK]);
      expect(deletions.map(deletion => [deletion.table, renderSql(deletion.where).params])).toEqual([[IndexerState, ["replay:gov"]]]);
    });

    it("hands off a tail exactly as long as the bound", async () => {
      const { committer } = setup({ syncCheckpoint: 12 });
      const loadBlocks = vi.fn(async () => [buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)]);

      const result = await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 2, loadBlocks });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
    });

    it("refuses without loading or writing when sync is further ahead than the bound", async () => {
      const { committer, deletions, govWriter, operations } = setup({ syncCheckpoint: 13 });
      const loadBlocks = vi.fn();

      const result = await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 2, loadBlocks });

      expect(result).toEqual({ completed: false, lastReplayedHeight: 10 });
      expect(loadBlocks).not.toHaveBeenCalled();
      expect(govWriter.write).not.toHaveBeenCalled();
      expect(deletions).toEqual([]);
      expect(operations).toEqual(["begin", "allow-idle", "lock", "read-sync", "commit"]);
    });

    it("refuses while sync is still below the replayed height", async () => {
      const { committer, deletions } = setup({ syncCheckpoint: 9 });
      const loadBlocks = vi.fn();

      const result = await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 5, loadBlocks });

      expect(result).toEqual({ completed: false, lastReplayedHeight: 10 });
      expect(loadBlocks).not.toHaveBeenCalled();
      expect(deletions).toEqual([]);
    });

    it("ends at the fixed height when no sync has ever run", async () => {
      const { committer, deletions, providerWriter } = setup();
      const blocks = [buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];
      const loadBlocks = vi.fn(async () => blocks);

      const result = await committer.commitHandoffTail({
        stream: "replay:provider",
        modules: new Set(["provider"]),
        nextHeight: 11,
        endWithoutSync: 12,
        maxBlocks: 5,
        loadBlocks
      });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
      expect(loadBlocks).toHaveBeenCalledExactlyOnceWith(11, 12);
      expect(providerWriter.write).toHaveBeenCalledTimes(1);
      expect(deletions).toHaveLength(1);
    });

    it("follows the sync checkpoint instead of the fixed end once sync has run", async () => {
      const { committer } = setup({ syncCheckpoint: 13 });
      const loadBlocks = vi.fn(async () => [buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12), buildBlock([MSG_SEND], 13)]);

      const result = await committer.commitHandoffTail({
        stream: "replay:provider",
        modules: new Set(["provider"]),
        nextHeight: 11,
        endWithoutSync: 11,
        maxBlocks: 5,
        loadBlocks
      });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 13 });
      expect(loadBlocks).toHaveBeenCalledExactlyOnceWith(11, 13);
    });

    it("removes the marker at the replayed height when neither a sync checkpoint nor a fixed end exists", async () => {
      const { committer, deletions } = setup();
      const loadBlocks = vi.fn();

      const result = await committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 5, loadBlocks });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 10 });
      expect(loadBlocks).not.toHaveBeenCalled();
      expect(deletions).toHaveLength(1);
    });

    it("applies every act migration segment in the tail's transaction and folds them in only after it commits", async () => {
      const { committer, actMigration, akashWriter, networkStatsWriter, insertedRows, operations } = setup({ syncCheckpoint: 12 });
      const blocks = [buildBlock([MSG_SEND], 10), buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];
      const segments = migrationSegments(blocks, 2);
      actMigration.segment.mockResolvedValue(segments);
      actMigration.applySegment.mockImplementation(async (_tx, segment) => {
        operations.push(`apply-migration:${segment.blocks.map(block => block.height).join()}`);
        return segment.step ? { upgradeApplied: true } : null;
      });

      const result = await committer.commitHandoffTail({
        stream: "replay:akash",
        modules: new Set(["akash"]),
        nextHeight: 10,
        maxBlocks: 5,
        loadBlocks: async () => blocks
      });

      expect(result).toEqual({ completed: true, lastReplayedHeight: 12 });
      expect(actMigration.segment).toHaveBeenCalledExactlyOnceWith(blocks);
      expect(akashWriter.write.mock.calls.map(call => call[1].length)).toEqual([2, 1]);
      expect(networkStatsWriter.write.mock.calls.map(call => call[1])).toEqual([blocks.slice(0, 2), blocks.slice(2)]);
      expect(operations).toEqual([
        "begin",
        "allow-idle",
        "lock",
        "read-sync",
        "apply-migration:10,11",
        "apply-migration:12",
        "delete-marker",
        "commit",
        "mark-committed",
        "mark-committed"
      ]);
      expect(actMigration.markCommitted.mock.calls).toEqual([
        [segments[0], { upgradeApplied: true }],
        [segments[1], null]
      ]);
      expect(insertedRows.filter(call => call.table === IndexerState)).toEqual([]);
    });

    it("folds no migration segment in when the tail's transaction fails", async () => {
      const { committer, actMigration } = setup({ syncCheckpoint: 12, failMarkerDeletion: true });
      const blocks = [buildBlock([MSG_SEND], 11), buildBlock([MSG_SEND], 12)];

      await expect(
        committer.commitHandoffTail({ stream: "replay:akash", modules: new Set(["akash"]), nextHeight: 11, maxBlocks: 5, loadBlocks: async () => blocks })
      ).rejects.toThrow("marker deletion failed");
      expect(actMigration.markCommitted).not.toHaveBeenCalled();
    });

    it.each([
      { name: "fewer blocks than the range", heights: [11] },
      { name: "more blocks than the range", heights: [11, 12, 13] },
      { name: "a different first height", heights: [12, 13] }
    ])("rejects a loaded tail with $name", async ({ heights }) => {
      const { committer, deletions, govWriter } = setup({ syncCheckpoint: 12 });
      const loadBlocks = vi.fn(async () => heights.map(height => buildBlock([MSG_SEND], height)));

      await expect(committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 5, loadBlocks })).rejects.toThrow(
        "The handoff tail must cover 11-12"
      );
      expect(govWriter.write).not.toHaveBeenCalled();
      expect(deletions).toEqual([]);
    });

    it("rejects a loaded tail with a gap", async () => {
      const { committer, deletions } = setup({ syncCheckpoint: 13 });
      const loadBlocks = vi.fn(async () => [11, 12, 14].map(height => buildBlock([MSG_SEND], height)));

      await expect(committer.commitHandoffTail({ stream: "replay:gov", modules: new Set(["gov"]), nextHeight: 11, maxBlocks: 5, loadBlocks })).rejects.toThrow(
        "Non-contiguous batch"
      );
      expect(deletions).toEqual([]);
    });
  });

  function migrationSegments(blocks: DecodedBlock[], firstSegmentLength: number): ActMigrationSegment[] {
    const observations = { lastAktUsdPrice: null };
    return [
      {
        blocks: blocks.slice(0, firstSegmentLength),
        step: {
          kind: "upgrade",
          height: blocks[firstSegmentLength - 1].height,
          bankTotals: { burnedUakt: 0n, burnedUsdc: 0n, mintedUact: 0n },
          validatable: true
        },
        observations
      },
      { blocks: blocks.slice(firstSegmentLength), step: null, observations }
    ];
  }

  function renderSql(query: unknown) {
    return new PgDialect().sqlToQuery(query as SQL);
  }

  function setup(input?: {
    selectResults?: Array<Array<{ id: number; type: string }>>;
    insertReturning?: Array<{ id: number; type: string }>;
    messagesWithNullBody?: Array<{ height: number; txIndex: number; index: number }>;
    replayMarkers?: ReplayableModule[];
    syncCheckpoint?: number;
    failMarkerDeletion?: boolean;
    network?: EnvConfig["NETWORK"];
  }) {
    const selectResults = [...(input?.selectResults ?? [[]])];
    const insertedRows: Array<{ table: unknown; rows: unknown }> = [];
    const bulkInserts: Array<{ table: unknown; rows: unknown[]; options?: BulkInsertOptions }> = [];
    const conflictUpdates: Array<{ table: unknown; config: { set: Record<string, unknown>; setWhere?: unknown } }> = [];
    const deletions: Array<{ table: unknown; where: unknown }> = [];
    const executed: unknown[] = [];
    const operations: string[] = [];
    const replayMarkerReads: string[] = [];
    let inTransaction = false;

    const selectIndexerState = (where: unknown) => {
      const { params } = renderSql(where);
      if (params.includes("replay:%")) {
        replayMarkerReads.push(inTransaction ? "transaction" : "base");
        return (input?.replayMarkers ?? []).map(module => ({ stream: `replay:${module}`, lastHeight: 9, updatedAt: new Date() }));
      }
      if (params.includes("sync")) {
        operations.push("read-sync");
      }
      if (params.includes("sync") && input?.syncCheckpoint !== undefined) {
        return [{ stream: "sync", lastHeight: input.syncCheckpoint, updatedAt: new Date() }];
      }
      return [];
    };

    const bulkInserter = mock<BulkInserter>();
    bulkInserter.insert.mockImplementation(async (_tx, table, rows, options) => {
      if (rows.length === 0) {
        return [];
      }
      insertedRows.push({ table, rows });
      bulkInserts.push({ table, rows, options });
      return [];
    });

    const dbFake = {
      select: () => ({
        from: (table: unknown) => ({
          where: (where: unknown) => {
            if (table === IndexerState) {
              return Promise.resolve(selectIndexerState(where));
            }
            return Promise.resolve(table === Messages ? input?.messagesWithNullBody ?? [] : selectResults.shift() ?? []);
          }
        })
      }),
      execute: (query: unknown) => {
        if (renderSql(query).sql.startsWith("SET LOCAL idle_in_transaction_session_timeout = 0")) {
          operations.push("allow-idle");
          return Promise.resolve([]);
        }
        executed.push(query);
        operations.push("lock");
        insertedRows.push({ table: HANDOFF_LOCK, rows: [] });
        return Promise.resolve([]);
      },
      insert: (table: unknown) => ({
        values: (rows: unknown) => {
          insertedRows.push({ table, rows });
          return {
            onConflictDoNothing: () =>
              Object.assign(Promise.resolve(), {
                returning: () => Promise.resolve(input?.insertReturning ?? [])
              }),
            onConflictDoUpdate: (config: { set: Record<string, unknown>; setWhere?: unknown }) => {
              conflictUpdates.push({ table, config });
              return Promise.resolve();
            }
          };
        }
      }),
      delete: (table: unknown) => ({
        where: (where: unknown) => {
          if (table === IndexerState && input?.failMarkerDeletion) {
            return Promise.reject(new Error("marker deletion failed"));
          }
          deletions.push({ table, where });
          if (table === IndexerState) {
            operations.push("delete-marker");
          }
          return Promise.resolve();
        }
      }),
      transaction: async (callback: (tx: unknown) => Promise<unknown>) => {
        operations.push("begin");
        inTransaction = true;
        try {
          const result = await callback(dbFake);
          operations.push("commit");
          return result;
        } finally {
          inTransaction = false;
        }
      }
    };

    const interner = mock<AccountInterner>();
    interner.resolve.mockImplementation(async addresses => new Map([...addresses].map((address, index) => [address, index + 1])));

    const balanceWriter = mock<BalanceWriter>();
    balanceWriter.write.mockImplementation(async () => {
      insertedRows.push({ table: BALANCE_WRITE, rows: [] });
    });

    const govWriter = mock<GovWriter>();
    const akashWriter = mock<AkashWriter>();
    akashWriter.write.mockResolvedValue({ networkDeltas: [] });
    const providerWriter = mock<ProviderWriter>();
    const bmeWriter = mock<BmeWriter>();
    const bmeSupplyWriter = mock<BmeSupplyWriter>();
    const sinkWriter = mock<SinkWriter>();
    const stakingUnbondingWriter = mock<StakingUnbondingWriter>();
    const stakeChangeWriter = mock<StakeChangeWriter>();
    const validatorPowerWriter = mock<ValidatorPowerWriter>();
    const eventsWriter = mock<EventsWriter>();
    eventsWriter.internTypes.mockResolvedValue(new Map([["transfer", 3]]));
    const signaturesWriter = mock<BlockSignaturesWriter>();
    signaturesWriter.prepare.mockResolvedValue([]);
    const networkStatsWriter = mock<NetworkStatsWriter>();
    const actMigration = mock<ActMigrationService>();
    actMigration.segment.mockImplementation(async blocks => [{ blocks, step: null, observations: { lastAktUsdPrice: null } }]);
    actMigration.applySegment.mockResolvedValue(null);
    actMigration.markCommitted.mockImplementation(() => {
      operations.push("mark-committed");
    });
    const logger = mock<LoggerService>();
    const committer = new BlockCommitterService(
      dbFake as unknown as ChainDatabase,
      bulkInserter,
      interner,
      balanceWriter,
      govWriter,
      akashWriter,
      providerWriter,
      bmeWriter,
      bmeSupplyWriter,
      sinkWriter,
      stakingUnbondingWriter,
      stakeChangeWriter,
      validatorPowerWriter,
      eventsWriter,
      signaturesWriter,
      networkStatsWriter,
      actMigration,
      mock<EnvConfig>({ NETWORK: input?.network ?? "sandbox" }),
      logger
    );
    return {
      committer,
      replayMarkerReads,
      insertedRows,
      bulkInserts,
      conflictUpdates,
      deletions,
      executed,
      operations,
      interner,
      balanceWriter,
      govWriter,
      akashWriter,
      providerWriter,
      bmeWriter,
      bmeSupplyWriter,
      sinkWriter,
      stakingUnbondingWriter,
      stakeChangeWriter,
      validatorPowerWriter,
      eventsWriter,
      signaturesWriter,
      networkStatsWriter,
      actMigration,
      logger
    };
  }

  function buildBlock(
    typeUrls: Array<string | { typeUrl: string; decodeFailure: MessageDecodeFailure }>,
    height = 10,
    tx?: { events?: DecodedEvent[]; signerAddresses?: string[]; blockEvents?: DecodedEvent[]; metadata?: Partial<DecodedTransaction> }
  ): DecodedBlock {
    return {
      height,
      datetime: new Date("2026-08-11T00:00:00Z"),
      hash: Buffer.from("aa".repeat(32), "hex"),
      parentHash: null,
      proposerAddress: "PROPOSER",
      transactions: [
        {
          index: 0,
          hash: Buffer.from("bb".repeat(32), "hex"),
          code: 0,
          gasUsed: 0,
          gasWanted: 0,
          fee: [],
          messages: typeUrls.map((entry, index) =>
            typeof entry === "string"
              ? { index, typeUrl: entry, body: null }
              : { index, typeUrl: entry.typeUrl, body: null, decodeFailure: entry.decodeFailure }
          ),
          events: tx?.events ?? [],
          signerAddresses: tx?.signerAddresses ?? [],
          feePayer: null,
          feeGranter: null,
          memo: null,
          timeoutHeight: null,
          signers: [],
          codespace: null,
          errorLog: null,
          ...tx?.metadata
        }
      ],
      blockEvents: tx?.blockEvents ?? [],
      explorerBlockEvents: [],
      validatorPowers: [],
      lastCommit: null
    };
  }

  function coinSpent(spender: string, amount: string): DecodedEvent {
    return { type: "coin_spent", attributes: { spender, amount } };
  }

  function coinReceived(receiver: string, amount: string): DecodedEvent {
    return { type: "coin_received", attributes: { receiver, amount } };
  }

  function transfer(sender: string, recipient: string, amount: string): DecodedEvent {
    return { type: "transfer", attributes: { sender, recipient, amount } };
  }
});
