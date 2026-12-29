export interface DeferrableIndex {
  schema: string;
  name: string;
  /** Safe to run again after a restore stopped between creating the index and deleting its record. */
  createStatement: string;
}

/**
 * Secondary indexes no writer consults. Primary keys and unique indexes stay because the natural-key
 * upserts depend on them, and `balance_changes_account_denom_height_idx` stays because the ledger
 * seeks through it for every batch's running-balance baseline.
 */
export const DEFERRABLE_INDEXES: readonly DeferrableIndex[] = [
  {
    schema: "cosmos",
    name: "blocks_datetime_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS blocks_datetime_idx ON cosmos.blocks USING btree (datetime)"
  },
  {
    schema: "cosmos",
    name: "blocks_hash_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS blocks_hash_idx ON cosmos.blocks USING hash (hash)"
  },
  {
    schema: "cosmos",
    name: "blocks_proposer_address_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS blocks_proposer_address_height_idx ON cosmos.blocks USING btree (proposer_address, height)"
  },
  {
    schema: "cosmos",
    name: "transactions_hash_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS transactions_hash_idx ON cosmos.transactions USING hash (hash)"
  },
  {
    schema: "cosmos",
    name: "transactions_memo_height_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS transactions_memo_height_idx ON cosmos.transactions USING btree (memo, height, index) WHERE (length(memo) <= 256)"
  },
  {
    schema: "cosmos",
    name: "transactions_failed_height_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS transactions_failed_height_idx ON cosmos.transactions USING btree (height, index, code, codespace) WHERE (code <> 0)"
  },
  {
    schema: "cosmos",
    name: "messages_type_id_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS messages_type_id_height_idx ON cosmos.messages USING btree (type_id, height, tx_index, index)"
  },
  {
    schema: "cosmos",
    name: "message_dead_letters_type_id_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS message_dead_letters_type_id_idx ON cosmos.message_dead_letters USING btree (type_id)"
  },
  {
    schema: "cosmos",
    name: "block_events_type_ids_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS block_events_type_ids_idx ON cosmos.block_events USING gin (type_ids)"
  },
  {
    schema: "cosmos",
    name: "balance_changes_account_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS balance_changes_account_height_idx ON cosmos.balance_changes USING btree (account_id, height, event_index)"
  },
  {
    schema: "akash",
    name: "deployments_owner_created_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS deployments_owner_created_idx ON akash.deployments USING btree (owner_account_id, created_height)"
  },
  {
    schema: "akash",
    name: "deployments_owner_open_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS deployments_owner_open_idx ON akash.deployments USING btree (owner_account_id, created_height) WHERE (closed_height IS NULL)"
  },
  {
    schema: "akash",
    name: "deployments_created_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS deployments_created_height_idx ON akash.deployments USING btree (created_height)"
  },
  {
    schema: "akash",
    name: "deployments_dseq_text_owner_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS deployments_dseq_text_owner_idx ON akash.deployments USING btree (((dseq)::text), owner_account_id)"
  },
  {
    schema: "akash",
    name: "deployments_owner_legacy_open_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS deployments_owner_legacy_open_idx ON akash.deployments USING btree (owner_account_id, created_height) WHERE ((COALESCE(closed_height, leases_closed_height))::integer IS NULL)"
  },
  {
    schema: "akash",
    name: "leases_provider_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS leases_provider_idx ON akash.leases USING btree (provider_account_id, closed_height, created_height)"
  },
  {
    schema: "akash",
    name: "leases_open_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS leases_open_idx ON akash.leases USING btree (deployment_id) WHERE (closed_height IS NULL)"
  },
  {
    schema: "akash",
    name: "leases_provider_created_covering_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS leases_provider_created_covering_idx ON akash.leases USING btree (provider_account_id, created_height, closed_height, predicted_closed_height, deployment_id, gseq, oseq, bseq)"
  },
  {
    schema: "akash",
    name: "leases_closed_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS leases_closed_height_idx ON akash.leases USING btree (closed_height)"
  },
  {
    schema: "akash",
    name: "deployment_events_lease_created_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS deployment_events_lease_created_idx ON akash.deployment_events USING btree (height, tx_index, msg_index, deployment_id) WHERE (type = 'lease_created'::akash.deployment_event_type)"
  },
  {
    schema: "akash",
    name: "bme_ledger_records_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS bme_ledger_records_height_idx ON akash.bme_ledger_records USING btree (height)"
  },
  {
    schema: "akash",
    name: "bme_ledger_records_burned_denom_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS bme_ledger_records_burned_denom_height_idx ON akash.bme_ledger_records USING btree (burned_denom, height)"
  },
  {
    schema: "akash",
    name: "bme_ledger_records_minted_to_denom_height_idx",
    createStatement:
      "CREATE INDEX IF NOT EXISTS bme_ledger_records_minted_to_denom_height_idx ON akash.bme_ledger_records USING btree (minted_to_account_id, minted_denom, height)"
  },
  {
    schema: "akash",
    name: "bme_canceled_records_height_idx",
    createStatement: "CREATE INDEX IF NOT EXISTS bme_canceled_records_height_idx ON akash.bme_canceled_records USING btree (height)"
  }
];
