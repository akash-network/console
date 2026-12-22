import type { PgTable } from "drizzle-orm/pg-core";

import {
  AccountBalances,
  AccountTxs,
  ActMigrationQueue,
  ActMigrationState,
  BalanceChanges,
  Bids,
  BlockEvents,
  BlockSignatures,
  BmeCanceledRecords,
  BmeLedgerRecords,
  BmeStatusChanges,
  BmeSupplyTotals,
  DeploymentEvents,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  GpuDailyPrices,
  GpuPriceFoldedDays,
  LeaseMemoDeployments,
  Leases,
  NetworkBlockTotals,
  NetworkLeaseExpiries,
  NetworkRollups,
  NetworkState,
  ProposalDeposits,
  Proposals,
  ProposalVotes,
  ProviderAuditSignatures,
  Providers,
  SinkTotalsSnapshots,
  SinkTransfers,
  StakeChanges,
  StakingUnbondings,
  ValidatorPowerDays
} from "@src/db/schema";
import { GENESIS_STREAM } from "@src/genesis/genesis-import.service";
import type { ReplayableModule } from "@src/pipeline/modules";
import { LEASE_MEMO_DEPLOYMENTS_STREAM } from "@src/services/provider-lease-revenues/memo-lease-events";

/** Everything a module replay owns: its tables, and the `indexer_state` streams (LIKE patterns) that hold its progress markers. */
export interface ModuleOwnership {
  tables: PgTable[];
  statePatterns: string[];
}

/**
 * The akash module carries the network aggregates and the ACT migration with it because they are folded
 * from the same reducer pass. The balance module owns the genesis seed rows, so its reset drops the genesis
 * marker and the replay re-seeds before block 1. `accounts` and `consensus_addresses` are shared and never reset.
 */
export const MODULE_OWNERSHIP: Record<ReplayableModule, ModuleOwnership> = {
  balance: { tables: [BalanceChanges, AccountBalances, AccountTxs], statePatterns: [GENESIS_STREAM] },
  gov: { tables: [Proposals, ProposalVotes, ProposalDeposits], statePatterns: [] },
  akash: {
    tables: [
      DeploymentEvents,
      LeaseMemoDeployments,
      GpuPriceFoldedDays,
      GpuDailyPrices,
      Leases,
      Bids,
      DeploymentGroupResources,
      DeploymentGroups,
      ActMigrationQueue,
      Deployments,
      NetworkLeaseExpiries,
      NetworkState,
      NetworkRollups,
      NetworkBlockTotals,
      ActMigrationState
    ],
    statePatterns: ["act-migration:%", LEASE_MEMO_DEPLOYMENTS_STREAM]
  },
  provider: { tables: [Providers, ProviderAuditSignatures], statePatterns: [] },
  bme: { tables: [BmeLedgerRecords, BmeStatusChanges, BmeCanceledRecords, BmeSupplyTotals], statePatterns: [] },
  sink: { tables: [SinkTransfers, SinkTotalsSnapshots], statePatterns: [] },
  staking: { tables: [StakingUnbondings, StakeChanges, ValidatorPowerDays], statePatterns: [] },
  events: { tables: [BlockEvents], statePatterns: [] },
  signatures: { tables: [BlockSignatures], statePatterns: [] }
};
