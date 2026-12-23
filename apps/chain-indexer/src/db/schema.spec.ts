import type { SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import {
  AccountBalances,
  Accounts,
  AccountTxs,
  BalanceChanges,
  Bids,
  Blocks,
  BlockSignatures,
  ConsensusAddresses,
  Delegations,
  DeploymentEvents,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  IbcTransfers,
  Leases,
  MessageDeadLetters,
  Messages,
  NetworkRollups,
  ProposalDeposits,
  Proposals,
  ProposalVotes,
  ProviderAuditSignatures,
  Providers,
  Transactions,
  UnbondingDelegations,
  Validators
} from "@src/db/schema";

describe("cosmos genesis schema", () => {
  it("interns accounts under a unique address index", () => {
    const config = getTableConfig(Accounts);

    expect(config.name).toBe("accounts");
    expect(config.columns.map(column => column.name)).toContain("is_module_account");
    expect(config.indexes).toHaveLength(1);
  });

  it("keys current balances by account and denom with an account foreign key", () => {
    const config = getTableConfig(AccountBalances);

    expect(config.columns.map(column => column.name).sort()).toEqual(["account_id", "amount", "denom"]);
    expect(config.primaryKeys).toHaveLength(1);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("references accounts from the ledger for both the holder and the counterparty", () => {
    const config = getTableConfig(BalanceChanges);

    expect(config.foreignKeys).toHaveLength(2);
    config.foreignKeys.forEach(foreignKey => expect(foreignKey.reference().foreignColumns[0].name).toBe("id"));
  });

  it("makes the ledger idempotent by keying it on (height, event_index)", () => {
    const config = getTableConfig(BalanceChanges);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["height", "event_index"]);
  });

  it("indexes the ledger by account and denom for the running balance, and by account and height for an address's history", () => {
    const indexes = getTableConfig(BalanceChanges).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined))
    }));

    expect(indexes).toEqual([
      { name: "balance_changes_account_denom_height_idx", columns: ["account_id", "denom", "height"] },
      { name: "balance_changes_account_height_idx", columns: ["account_id", "height", "event_index"] }
    ]);
  });

  it("keys the address activity log by account, height and tx", () => {
    const config = getTableConfig(AccountTxs);

    expect(config.name).toBe("account_txs");
    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["account_id", "height", "tx_index"]);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys delegations by delegator and validator with a delegator foreign key", () => {
    const config = getTableConfig(Delegations);

    expect(config.primaryKeys).toHaveLength(1);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys validators by operator address", () => {
    const config = getTableConfig(Validators);

    expect(config.name).toBe("validators");
    expect(config.columns.map(column => column.name)).toContain("operator_address");
  });

  it("enriches validators with snapshot-sourced bond state", () => {
    const config = getTableConfig(Validators);

    expect(config.columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["jailed", "status", "tokens", "delegator_shares", "unbonding_height", "unbonding_time"])
    );
  });

  it("keys unbonding delegations by delegator, validator and creation height", () => {
    const config = getTableConfig(UnbondingDelegations);

    expect(config.name).toBe("unbonding_delegations");
    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["delegator_account_id", "validator_operator_address", "creation_height"]);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys proposals by their on-chain id with an optional proposer foreign key", () => {
    const config = getTableConfig(Proposals);

    expect(config.name).toBe("proposals");
    expect(config.columns.find(column => column.name === "id")?.primary).toBe(true);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys proposal votes by proposal and voter", () => {
    const config = getTableConfig(ProposalVotes);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["proposal_id", "voter_account_id"]);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys proposal deposits by proposal, depositor and height", () => {
    const config = getTableConfig(ProposalDeposits);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["proposal_id", "depositor_account_id", "height"]);
  });

  it("keys message dead letters like messages and keeps the raw bytes with the error", () => {
    const config = getTableConfig(MessageDeadLetters);

    expect(config.name).toBe("message_dead_letters");
    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["height", "tx_index", "index"]);
    expect(config.columns.map(column => column.name).sort()).toEqual(["error", "height", "index", "raw", "tx_index", "type_id"]);
    expect(config.foreignKeys).toHaveLength(1);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });
});

describe("akash deployment schema", () => {
  it("keys deployments naturally by owner and dseq with denormalized resource totals", () => {
    const config = getTableConfig(Deployments);

    expect(config.name).toBe("deployments");
    const ownerDseq = config.indexes.find(index => index.config.name === "deployments_owner_dseq_idx");
    expect(ownerDseq?.config.unique).toBe(true);
    expect(config.columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["cpu_units", "gpu_units", "memory_bytes", "ephemeral_storage_bytes", "persistent_storage_bytes"])
    );
  });

  it("indexes deployments by owner, by owner while open, by the block that created them, and as the legacy views read them", () => {
    const indexes = getTableConfig(Deployments).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined)),
      isPartial: index.config.where !== undefined
    }));

    expect(indexes).toEqual([
      { name: "deployments_owner_dseq_idx", columns: ["owner_account_id", "dseq"], isPartial: false },
      { name: "deployments_owner_created_idx", columns: ["owner_account_id", "created_height"], isPartial: false },
      { name: "deployments_owner_open_idx", columns: ["owner_account_id", "created_height"], isPartial: true },
      { name: "deployments_created_height_idx", columns: ["created_height"], isPartial: false },
      { name: "deployments_dseq_text_owner_idx", columns: [undefined, "owner_account_id"], isPartial: false },
      { name: "deployments_owner_legacy_open_idx", columns: ["owner_account_id", "created_height"], isPartial: true }
    ]);
  });

  it("keeps the legacy open-deployments index to the rows the legacy deployment view reports without a close height", () => {
    const openIndex = getTableConfig(Deployments).indexes.find(index => index.config.name === "deployments_owner_legacy_open_idx");

    expect(new PgDialect().sqlToQuery(openIndex!.config.where!).sql).toBe(
      '(COALESCE("akash"."deployments"."closed_height", "akash"."deployments"."leases_closed_height"))::integer IS NULL'
    );
  });

  it("keeps the open-deployments index to rows without a close height", () => {
    const openIndex = getTableConfig(Deployments).indexes.find(index => index.config.name === "deployments_owner_open_idx");

    expect(new PgDialect().sqlToQuery(openIndex!.config.where!).sql).toBe('"akash"."deployments"."closed_height" IS NULL');
  });

  it("indexes deployments by dseq as the legacy views compare it, as text", () => {
    const dseqIndex = getTableConfig(Deployments).indexes.find(index => index.config.name === "deployments_dseq_text_owner_idx");
    const [dseqColumn] = dseqIndex!.config.columns;

    expect(new PgDialect().sqlToQuery(dseqColumn as SQL).sql).toBe('("akash"."deployments"."dseq"::text)');
  });

  it("tracks escrow state and the replay watermark on the deployment row", () => {
    const config = getTableConfig(Deployments);

    expect(config.columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["deposit", "balance", "withdrawn_amount", "block_rate", "last_withdraw_height", "last_processed_height", "close_reason"])
    );
  });

  it("keys groups by deployment and gseq", () => {
    const config = getTableConfig(DeploymentGroups);

    const deploymentGseq = config.indexes.find(index => index.config.name === "deployment_groups_deployment_gseq_idx");
    expect(deploymentGseq?.config.unique).toBe(true);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
  });

  it("keys group resources by group and position in the spec", () => {
    const config = getTableConfig(DeploymentGroupResources);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["deployment_group_id", "idx"]);
  });

  it("keys bids by the full on-chain bid id and keeps them on close via state", () => {
    const config = getTableConfig(Bids);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["deployment_id", "gseq", "oseq", "bseq", "provider_account_id"]);
    expect(config.columns.map(column => column.name)).toContain("state");
  });

  it("keys leases like bids and carries denormalized resource totals", () => {
    const config = getTableConfig(Leases);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["deployment_id", "gseq", "oseq", "bseq", "provider_account_id"]);
    expect(config.columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["predicted_closed_height", "withdrawn_amount", "cpu_units", "gpu_units", "memory_bytes"])
    );
  });

  it("indexes leases by provider and creation with every column the legacy provider graph reads, and by close height", () => {
    const indexes = getTableConfig(Leases).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined))
    }));

    expect(indexes).toEqual(
      expect.arrayContaining([
        {
          name: "leases_provider_created_covering_idx",
          columns: ["provider_account_id", "created_height", "closed_height", "predicted_closed_height", "deployment_id", "gseq", "oseq", "bseq"]
        },
        { name: "leases_closed_height_idx", columns: ["closed_height"] }
      ])
    );
  });

  it("keys the timeline by deployment, height and ordinal so re-commits conflict instead of duplicating", () => {
    const config = getTableConfig(DeploymentEvents);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["deployment_id", "height", "ordinal"]);
    expect(config.columns.find(column => column.name === "tx_index")?.notNull).toBe(false);
  });
});

describe("akash provider schema", () => {
  it("keys providers by their owner account with lifecycle heights and the replay watermark", () => {
    const config = getTableConfig(Providers);

    expect(config.name).toBe("providers");
    expect(config.columns.find(column => column.name === "owner_account_id")?.primary).toBe(true);
    expect(config.foreignKeys[0].reference().foreignColumns[0].name).toBe("id");
    expect(config.columns.map(column => column.name)).toEqual(
      expect.arrayContaining(["host_uri", "email", "website", "attributes", "last_processed_height", "created_height", "updated_height", "deleted_height"])
    );
  });

  it("keys audit signatures by owner, auditor and key with account foreign keys for both parties", () => {
    const config = getTableConfig(ProviderAuditSignatures);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["owner_account_id", "auditor_account_id", "key"]);
    expect(config.foreignKeys).toHaveLength(2);
    config.foreignKeys.forEach(foreignKey => expect(foreignKey.reference().foreignColumns[0].name).toBe("id"));
    expect(config.columns.map(column => column.name)).toEqual(expect.arrayContaining(["value", "height"]));
  });

  it("orders blocks by time in a b-tree and hashes their hash, so the first block after an instant, a block by hash and the blocks one validator proposed are one index lookup", () => {
    const indexes = getTableConfig(Blocks).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined)),
      method: index.config.method
    }));

    expect(indexes).toEqual([
      { name: "blocks_datetime_idx", columns: ["datetime"], method: "btree" },
      { name: "blocks_hash_idx", columns: ["hash"], method: "hash" },
      { name: "blocks_proposer_address_height_idx", columns: ["proposer_address", "height"], method: "btree" }
    ]);
  });

  it("orders one type's messages by height and position, so a height window of one type is one index range", () => {
    const indexes = getTableConfig(Messages).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined))
    }));

    expect(indexes).toEqual([{ name: "messages_type_id_height_idx", columns: ["type_id", "height", "tx_index", "index"] }]);
  });

  it("keys messages by height, transaction and position", () => {
    const config = getTableConfig(Messages);

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["height", "tx_index", "index"]);
  });

  it("keys transactions by height and position and finds one by hash through a hash index", () => {
    const config = getTableConfig(Transactions);
    const hashIndex = config.indexes.find(index => index.config.name === "transactions_hash_idx")!;

    expect(config.primaryKeys[0].columns.map(column => column.name)).toEqual(["height", "index"]);
    expect(config.indexes).toHaveLength(3);
    expect(hashIndex.config.method).toBe("hash");
    expect(hashIndex.config.columns.map(column => ("name" in column ? column.name : undefined))).toEqual(["hash"]);
  });

  it("orders the transactions by memo and height, leaving out the ones without a memo or with one too long for an index entry", () => {
    const memoIndex = getTableConfig(Transactions).indexes.find(index => index.config.name === "transactions_memo_height_idx")!;

    expect(memoIndex.config.columns.map(column => ("name" in column ? column.name : undefined))).toEqual(["memo", "height", "index"]);
    expect(new PgDialect().sqlToQuery(memoIndex.config.where!).sql).toBe('length("cosmos"."transactions"."memo") <= 256');
  });

  it("orders the failed transactions by height and position, holding their code and codespace for an index-only count", () => {
    const failedIndex = getTableConfig(Transactions).indexes.find(index => index.config.name === "transactions_failed_height_idx")!;

    expect(failedIndex.config.columns.map(column => ("name" in column ? column.name : undefined))).toEqual(["height", "index", "code", "codespace"]);
    expect(new PgDialect().sqlToQuery(failedIndex.config.where!).sql).toBe('"cosmos"."transactions"."code" <> 0');
  });

  it("answers which deployment a lease-creating message belongs to from the lease-created index alone", () => {
    const indexes = getTableConfig(DeploymentEvents).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined)),
      where: new PgDialect().sqlToQuery(index.config.where!).sql
    }));

    expect(indexes).toEqual([
      {
        name: "deployment_events_lease_created_idx",
        columns: ["height", "tx_index", "msg_index", "deployment_id"],
        where: `"akash"."deployment_events"."type" = 'lease_created'`
      }
    ]);
  });

  it("reads transfers with other chains by height or channel, and the waiting and failed ones from indexes of their own", () => {
    const indexes = getTableConfig(IbcTransfers).indexes.map(({ config: { name, columns, where } }) => ({
      name,
      columns: columns.map(column => ("name" in column ? column.name : undefined)),
      where: where && new PgDialect().sqlToQuery(where).sql
    }));

    expect(indexes).toEqual([
      { name: "ibc_transfers_height_idx", columns: ["height", "tx_index"], where: undefined },
      { name: "ibc_transfers_channel_height_idx", columns: ["channel", "direction", "height", "tx_index"], where: undefined },
      { name: "ibc_transfers_waiting_idx", columns: ["channel", "height"], where: `"cosmos"."ibc_transfers"."outcome" IS NULL` },
      {
        name: "ibc_transfers_failed_idx",
        columns: ["height", "tx_index"],
        where: `"cosmos"."ibc_transfers"."outcome" IN ('refused', 'timed_out')`
      }
    ]);
  });

  it("lets a block be matched to the day it closes through a unique index on the close height", () => {
    const indexes = getTableConfig(NetworkRollups).indexes.map(index => ({
      name: index.config.name,
      columns: index.config.columns.map(column => ("name" in column ? column.name : undefined)),
      isUnique: index.config.unique
    }));

    expect(indexes).toEqual([{ name: "network_rollups_close_height_idx", columns: ["close_height"], isUnique: true }]);
  });
  it("interns consensus addresses under a unique index", () => {
    const config = getTableConfig(ConsensusAddresses);

    expect(config.schema).toBe("cosmos");
    expect(config.name).toBe("consensus_addresses");
    expect(config.columns.map(column => [column.name, column.notNull])).toEqual([
      ["id", true],
      ["hex_address", true]
    ]);
    expect(config.indexes.map(index => ({ name: index.config.name, unique: index.config.unique }))).toEqual([
      { name: "consensus_addresses_hex_address_idx", unique: true }
    ]);
  });

  it("keys block signatures by height with the signed, nil and missed validators as integer arrays", () => {
    const config = getTableConfig(BlockSignatures);

    expect(config.schema).toBe("cosmos");
    expect(config.name).toBe("block_signatures");
    expect(config.columns.map(column => [column.name, column.getSQLType(), column.notNull, column.primary])).toEqual([
      ["height", "bigint", true, true],
      ["signed_validator_ids", "integer[]", true, false],
      ["nil_validator_ids", "integer[]", true, false],
      ["missed_validator_ids", "integer[]", true, false],
      ["unidentified_missed_count", "integer", true, false]
    ]);
  });
});
