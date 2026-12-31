import type { FeeCoin } from "@src/db/schema";
import type { ExplorerEvent } from "@src/events/explorer-events";
import type { TxSigner } from "@src/pipeline/tx-signers";
import type { DecodedLastCommit } from "@src/signatures/last-commit";
import type { ValidatorPower } from "@src/staking/validator-power";

export interface DecodedMessage {
  index: number;
  typeUrl: string;
  body: unknown | null;
  /** Present when the body could not be decoded (unregistered type or corrupt bytes); the committer dead-letters it. Ignored and oversized messages carry a null body without a failure. */
  decodeFailure?: MessageDecodeFailure;
}

export interface MessageDecodeFailure {
  raw: Uint8Array;
  error: string;
}

/** An ABCI event with base64-normalized attributes flattened to a key→value map. `msgIndex` links the event to its message where present. */
export interface DecodedEvent {
  type: string;
  attributes: Record<string, string>;
  msgIndex?: number;
}

export interface DecodedTransaction {
  index: number;
  hash: Buffer;
  code: number;
  gasUsed: number;
  gasWanted: number;
  fee: FeeCoin[];
  feePayer: string | null;
  feeGranter: string | null;
  memo: string | null;
  /** A uint64 kept as its exact decimal string. */
  timeoutHeight: string | null;
  signers: TxSigner[];
  codespace: string | null;
  /** The chain's error for a failed transaction; a successful one keeps none, since its log only repeats its events. */
  errorLog: string | null;
  messages: DecodedMessage[];
  events: DecodedEvent[];
  /** Every event of the transaction, unfiltered and in order, for the explorer's event log. */
  explorerEvents: ExplorerEvent[];
  signerAddresses: string[];
}

export interface DecodedBlock {
  height: number;
  datetime: Date;
  hash: Buffer;
  parentHash: Buffer | null;
  proposerAddress: string;
  transactions: DecodedTransaction[];
  blockEvents: DecodedEvent[];
  explorerBlockEvents: ExplorerEvent[];
  /** Null for the chain's first block, which commits no earlier one. */
  lastCommit: DecodedLastCommit | null;
  /** The voting power of every validator whose power the block changed. */
  validatorPowers: ValidatorPower[];
}
