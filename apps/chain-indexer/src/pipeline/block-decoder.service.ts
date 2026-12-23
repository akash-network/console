import { fromBase64 } from "@cosmjs/encoding";
import { decodeTxRaw } from "@cosmjs/proto-signing";
import { createHash } from "node:crypto";
import { inject, singleton } from "tsyringe";

import type { EnvConfig } from "@src/config/env.config";
import { toExplorerBlockEvents, toExplorerTxEvents } from "@src/events/explorer-events";
import { stripNulCharacters } from "@src/lib/strip-nul-characters";
import { toCanonicalJson } from "@src/pipeline/canonical-json";
import { decodeIfBase64 } from "@src/pipeline/decode-if-base64";
import type { DecodedBlock, DecodedEvent, DecodedMessage, DecodedTransaction, MessageDecodeFailure } from "@src/pipeline/decoded-block";
import { MAX_EXEC_DEPTH, MSG_EXEC_TYPE_URL } from "@src/pipeline/msg-exec";
import { deriveSignerAddresses } from "@src/pipeline/signer-addresses";
import { deriveTxSigners } from "@src/pipeline/tx-signers";
import { isIgnoredTypeUrl, UNSTORED_MESSAGE_FIELDS } from "@src/proto/type-catalog";
import { APP_CONFIG } from "@src/providers/app-config.provider";
import type { Registry } from "@src/providers/type-registry.provider";
import { TYPE_REGISTRY } from "@src/providers/type-registry.provider";
import type { RpcBlockResult, RpcBlockResultsResult, RpcEvent, RpcTxResult } from "@src/rpc/rpc-types";
import { parseLastCommit } from "@src/signatures/last-commit";
import { SINK_EVENT_TYPES } from "@src/sink/sink-deriver";
import { STAKING_UNBONDING_EVENT_TYPES } from "@src/staking/staking-unbonding-deriver";
import { parseValidatorPowers } from "@src/staking/validator-power";

/**
 * The ledger derives balances and reasons from the coin/transfer/mint/burn/slash/commission events; the gov events carry
 * proposal ids and lifecycle transitions for the governance handler; the akash events catch deployment and
 * lease closes that happen as side effects of other messages (group close, overdraw) — `akash.v1` is the
 * legacy string-attribute event of early mainnet, the typed events are the current chain's. The bme events
 * carry the executed/canceled ledger records and mint status transitions the BME handler derives from;
 * EventVaultFunded contributes nothing to the balance ledger (the vault's balance is already exact there)
 * but it is the only native BME event the upgrade block emits, so the ACT denom migration needs it to
 * detect the upgrade. The oracle price events supply that migration's conversion rate. The sink events carry
 * the Solana transfers and their totals, and the unbond events the unbonding log. Capturing the rest
 * would waste memory across backfill batches.
 */
const RELEVANT_EVENT_TYPES = new Set([
  "coin_spent",
  "coin_received",
  "transfer",
  "coinbase",
  "burn",
  "slash",
  "withdraw_commission",
  "submit_proposal",
  "proposal_deposit",
  "active_proposal",
  "inactive_proposal",
  "akash.v1",
  "akash.deployment.v1.EventDeploymentClosed",
  "akash.market.v1.EventLeaseClosed",
  "akash.bme.v1.EventLedgerRecordExecuted",
  "akash.bme.v1.EventMintStatusChange",
  "akash.bme.v1.EventLedgerRecordCanceled",
  "akash.bme.v1.EventVaultFunded",
  "akash.oracle.v1.EventPriceData",
  ...SINK_EVENT_TYPES,
  ...STAKING_UNBONDING_EVENT_TYPES
]);

const MSG_INDEX_ATTRIBUTE = "msg_index";

@singleton()
export class BlockDecoderService {
  readonly #registry: Registry;
  readonly #maxBodyBytes: number;

  constructor(@inject(TYPE_REGISTRY) registry: Registry, @inject(APP_CONFIG) config: EnvConfig) {
    this.#registry = registry;
    this.#maxBodyBytes = config.MESSAGE_BODY_MAX_BYTES;
  }

  decode(block: RpcBlockResult, blockResults: RpcBlockResultsResult): DecodedBlock {
    const rawTxs = block.block.data.txs;
    const txResults = blockResults.txs_results ?? [];

    if (rawTxs.length !== txResults.length) {
      throw new Error(`Block ${block.block.header.height} has ${rawTxs.length} txs but ${txResults.length} tx results`);
    }

    const blockEvents = rawBlockEvents(blockResults);

    return {
      height: parseInt(block.block.header.height),
      datetime: new Date(block.block.header.time),
      hash: Buffer.from(block.block_id.hash, "hex"),
      parentHash: block.block.header.last_block_id?.hash ? Buffer.from(block.block.header.last_block_id.hash, "hex") : null,
      proposerAddress: block.block.header.proposer_address,
      transactions: rawTxs.map((rawTx, index) => this.#decodeTransaction(rawTx, txResults[index], index)),
      blockEvents: this.#decodeEvents(blockEvents),
      explorerBlockEvents: toExplorerBlockEvents(blockEvents),
      lastCommit: parseLastCommit(block, blockEvents),
      validatorPowers: parseValidatorPowers(blockResults.validator_updates)
    };
  }

  #decodeTransaction(rawTxBase64: string, txResult: RpcTxResult, index: number): DecodedTransaction {
    const rawTx = fromBase64(rawTxBase64);
    const decodedTx = decodeTxRaw(rawTx);
    const code = txResult.code ?? 0;
    const { fee } = decodedTx.authInfo;

    return {
      index,
      hash: createHash("sha256").update(rawTx).digest(),
      code,
      gasUsed: parseGas(txResult.gas_used),
      gasWanted: parseGas(txResult.gas_wanted),
      fee: fee?.amount.map(({ denom, amount }) => ({ denom, amount })) ?? [],
      feePayer: nonEmptyText(fee?.payer),
      feeGranter: nonEmptyText(fee?.granter),
      memo: nonEmptyText(decodedTx.body.memo),
      timeoutHeight: decodedTx.body.timeoutHeight ? decodedTx.body.timeoutHeight.toString() : null,
      signers: deriveTxSigners(decodedTx.authInfo.signerInfos, txResult.events),
      codespace: code === 0 ? null : nonEmptyText(txResult.codespace),
      errorLog: code === 0 ? null : nonEmptyText(txResult.log),
      messages: decodedTx.body.messages.map((message, messageIndex) => this.#decodeMessage(message, messageIndex)),
      events: this.#decodeEvents(txResult.events),
      explorerEvents: toExplorerTxEvents(txResult.events),
      signerAddresses: deriveSignerAddresses(decodedTx.authInfo.signerInfos)
    };
  }

  #decodeEvents(rawEvents: RpcEvent[] | undefined): DecodedEvent[] {
    if (!rawEvents) {
      return [];
    }

    return rawEvents.filter(event => RELEVANT_EVENT_TYPES.has(event.type)).map(event => this.#decodeEvent(event));
  }

  #decodeEvent(event: RpcEvent): DecodedEvent {
    const attributes: Record<string, string> = {};
    let msgIndex: number | undefined;

    for (const attribute of event.attributes) {
      const key = stripNulCharacters(decodeIfBase64(attribute.key));
      const value = attribute.value ? stripNulCharacters(decodeIfBase64(attribute.value)) : "";
      attributes[key] = value;

      if (key === MSG_INDEX_ATTRIBUTE) {
        msgIndex = parseInt(value);
      }
    }

    return msgIndex === undefined ? { type: event.type, attributes } : { type: event.type, attributes, msgIndex };
  }

  #decodeMessage(message: { typeUrl: string; value: Uint8Array }, index: number): DecodedMessage {
    const { body, failure } = this.#decodeBody(message);

    return failure ? { index, typeUrl: message.typeUrl, body, decodeFailure: failure } : { index, typeUrl: message.typeUrl, body };
  }

  #decodeBody(message: { typeUrl: string; value: Uint8Array }): { body: unknown | null; failure?: MessageDecodeFailure } {
    if (isIgnoredTypeUrl(message.typeUrl)) {
      return { body: null };
    }

    try {
      const decoded = withoutUnstoredField(message.typeUrl, this.#registry.decode(message));
      const enriched = message.typeUrl === MSG_EXEC_TYPE_URL ? this.#decodeExecMessages(decoded, 1) : decoded;
      return { body: toCanonicalJson(enriched, this.#maxBodyBytes) };
    } catch (error) {
      return { body: null, failure: { raw: message.value, error: error instanceof Error ? error.message : String(error) } };
    }
  }

  /**
   * MsgExec carries its inner messages as Any, which canonical JSON would keep as opaque base64. Each
   * inner message additionally gets a `decoded` field so handlers can read authz-wrapped messages
   * (every managed-wallet deployment arrives this way). The raw `typeUrl`/`value` pair is kept, and an
   * inner message that fails to decode gets `decoded: null` rather than dead-lettering the whole exec.
   */
  #decodeExecMessages(decoded: unknown, depth: number): unknown {
    const record = decoded as { msgs?: Array<{ typeUrl: string; value: Uint8Array }> };
    if (!Array.isArray(record.msgs)) {
      return decoded;
    }

    const msgs = record.msgs.map(inner => {
      try {
        const innerDecoded = isIgnoredTypeUrl(inner.typeUrl) ? null : this.#registry.decode(inner);
        const enriched = inner.typeUrl === MSG_EXEC_TYPE_URL && depth < MAX_EXEC_DEPTH ? this.#decodeExecMessages(innerDecoded, depth + 1) : innerDecoded;
        return { ...inner, decoded: enriched };
      } catch {
        return { ...inner, decoded: null };
      }
    });

    return { ...record, msgs };
  }
}

function withoutUnstoredField(typeUrl: string, decoded: unknown): unknown {
  const unstoredField = UNSTORED_MESSAGE_FIELDS.get(typeUrl);

  return unstoredField ? Object.fromEntries(Object.entries(decoded as object).filter(([field]) => field !== unstoredField)) : decoded;
}

/** The chain caps gas at uint64 and Akash sets no block gas limit, so a proposer can include an absurd gas_wanted; clamping keeps it inside a bigint column. */
function parseGas(raw: string | undefined): number {
  return Math.min(Number(raw ?? "0"), Number.MAX_SAFE_INTEGER);
}

function nonEmptyText(value: string | undefined): string | null {
  return value ? stripNulCharacters(value) || null : null;
}

/** ABCI 2.0 (CometBFT 0.38+) merges begin/end block events into `finalize_block_events`; older nodes split them, mirroring the legacy indexer. */
function rawBlockEvents(blockResults: RpcBlockResultsResult): RpcEvent[] {
  return blockResults.finalize_block_events ?? [...(blockResults.begin_block_events ?? []), ...(blockResults.end_block_events ?? [])];
}
