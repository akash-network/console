export interface RpcStatusResult {
  node_info: {
    network: string;
  };
  sync_info: {
    latest_block_height: string;
    latest_block_time: string;
  };
}

export interface RpcBlockResult {
  block_id: {
    hash: string;
  };
  block: {
    header: {
      height: string;
      time: string;
      proposer_address: string;
      last_block_id?: {
        hash: string;
      };
    };
    data: {
      txs: string[];
    };
    last_commit?: RpcCommit;
  };
}

/** A precommit of the previous block. An absent validator's entry carries an empty address; the set it indexes is the previous block's. */
export interface RpcCommitSignature {
  block_id_flag: number;
  validator_address: string;
}

export interface RpcCommit {
  height: string;
  signatures: RpcCommitSignature[];
}

/** An ABCI event. Attribute keys/values may be base64-encoded depending on the CometBFT version, so callers normalize them. */
export interface RpcEvent {
  type: string;
  attributes: { key: string; value: string | null }[];
}

/** Fields marshaled with proto3 omitempty semantics may be absent when zero (e.g. code 0 on success). */
export interface RpcTxResult {
  code?: number;
  codespace?: string;
  log?: string;
  gas_used?: string;
  gas_wanted?: string;
  events?: RpcEvent[];
}

/** The new voting power of a validator, in whole tokens; the field is absent when the validator leaves the active set. */
export interface RpcValidatorUpdate {
  pub_key: { Sum: { value: { ed25519: string } } };
  power?: string;
}

export interface RpcBlockResultsResult {
  height: string;
  txs_results: RpcTxResult[] | null;
  validator_updates?: RpcValidatorUpdate[] | null;
  finalize_block_events?: RpcEvent[];
  begin_block_events?: RpcEvent[];
  end_block_events?: RpcEvent[];
}

/** CometBFT `/abci_query` response. `value` is base64-encoded protobuf (or null when the queried key is absent). */
export interface RpcAbciQueryResult {
  response: {
    code?: number;
    log?: string;
    value: string | null;
    height?: string;
  };
}

/** CometBFT `/genesis_chunked` response. `chunk`/`total` are marshaled as strings; `data` is base64-encoded genesis JSON. */
export interface RpcGenesisChunkResult {
  chunk: string | number;
  total: string | number;
  data: string;
}
