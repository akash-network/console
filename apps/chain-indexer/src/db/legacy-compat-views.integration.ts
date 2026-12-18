import { sql } from "drizzle-orm";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import {
  Accounts,
  Blocks,
  BmeSupplyTotals,
  DailyPrices,
  DeploymentGroups,
  Deployments,
  Leases,
  NetworkBlockTotals,
  NetworkRollups,
  NetworkState,
  ProviderAuditSignatures,
  Providers,
  Validators
} from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

const LEGACY_COLUMNS = {
  bid: ["bseq", "createdHeight", "dseq", "gseq", "id", "oseq", "owner", "price", "provider"],
  block: [
    "activeCPU",
    "activeEphemeralStorage",
    "activeGPU",
    "activeLeaseCount",
    "activeMemory",
    "activePersistentStorage",
    "activeProviderCount",
    "datetime",
    "dayId",
    "hash",
    "height",
    "isProcessed",
    "outstandingUact",
    "proposer",
    "totalLeaseCount",
    "totalTxCount",
    "totalUActSpent",
    "totalUAktSpent",
    "totalUUsdSpent",
    "totalUUsdcSpent",
    "totalUactBurnedForUakt",
    "totalUactMinted",
    "totalUaktBurnedForUact",
    "totalUaktReminted",
    "txCount",
    "vaultUakt"
  ],
  bme_ledger_record: [
    "burned_amount",
    "burned_denom",
    "burned_from",
    "burned_price",
    "height",
    "id",
    "minted_amount",
    "minted_denom",
    "minted_price",
    "minted_to",
    "remint_credit_accrued_amount",
    "remint_credit_issued_amount",
    "sequence"
  ],
  bme_status_change: ["collateral_ratio", "height", "id", "new_status", "previous_status"],
  day: ["aktPrice", "aktPriceChanged", "date", "firstBlockHeight", "id", "lastBlockHeight", "lastBlockHeightYet"],
  deployment: ["balance", "closedHeight", "createdHeight", "denom", "deposit", "dseq", "id", "lastWithdrawHeight", "owner", "withdrawnAmount"],
  deploymentGroup: ["deploymentId", "dseq", "gseq", "id", "owner"],
  deploymentGroupResource: [
    "count",
    "cpuUnits",
    "deploymentGroupId",
    "ephemeralStorageQuantity",
    "gpuModel",
    "gpuUnits",
    "gpuVendor",
    "id",
    "memoryQuantity",
    "persistentStorageQuantity",
    "price"
  ],
  lease: [
    "bseq",
    "closedHeight",
    "cpuUnits",
    "createdHeight",
    "denom",
    "deploymentGroupId",
    "deploymentId",
    "dseq",
    "ephemeralStorageQuantity",
    "gpuUnits",
    "gseq",
    "id",
    "memoryQuantity",
    "oseq",
    "owner",
    "persistentStorageQuantity",
    "predictedClosedHeight",
    "price",
    "providerAddress",
    "withdrawnAmount"
  ],
  provider: [
    "akashVersion",
    "cosmosSdkVersion",
    "createdHeight",
    "deletedHeight",
    "downtimeFirstSnapshotId",
    "email",
    "error",
    "failedCheckCount",
    "hostUri",
    "ip",
    "ipCountry",
    "ipCountryCode",
    "ipLat",
    "ipLon",
    "ipRegion",
    "ipRegionCode",
    "isOnline",
    "lastCheckDate",
    "lastSnapshotId",
    "lastSuccessfulSnapshotId",
    "nextCheckDate",
    "owner",
    "updatedHeight",
    "uptime1d",
    "uptime30d",
    "uptime7d",
    "website"
  ],
  providerAttribute: ["id", "key", "provider", "value"],
  providerAttributeSignature: ["auditor", "id", "key", "provider", "value"],
  sink_totals_snapshot: [
    "height",
    "minted_amount",
    "minted_count",
    "pending_amount",
    "pending_count",
    "refund_pending_amount",
    "refund_pending_count",
    "refunded_amount",
    "refunded_count",
    "voided_amount",
    "voided_count"
  ],
  sink_transfer: ["amount", "has_void_order", "height", "owner", "recipient", "sequence", "status", "status_height"],
  staking_unbonding: ["amount", "completion_time", "creation_height", "delegator", "height", "transaction_event_id", "type", "validator"],
  validator: [
    "accountAddress",
    "createdMsgId",
    "description",
    "hexAddress",
    "id",
    "identity",
    "keybaseAvatarUrl",
    "keybaseUsername",
    "maxChangeRate",
    "maxRate",
    "minSelfDelegation",
    "moniker",
    "operatorAddress",
    "rate",
    "securityContact",
    "website"
  ]
};

describe("legacy_compat views", () => {
  it("serves every chain table of the legacy indexer under its legacy column names", async () => {
    const { db } = await setup();

    const columns = await db.execute<{ relation: string; columns: string[] }>(sql`
      SELECT c.relname AS relation, array_agg(a.attname::text ORDER BY a.attname COLLATE "C") AS columns
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'legacy_compat' AND a.attnum > 0 AND NOT a.attisdropped
      GROUP BY c.relname
    `);

    expect(Object.fromEntries(columns.map(row => [row.relation, row.columns]))).toEqual(LEGACY_COLUMNS);
  });

  it("closes a deployment at its last lease's close when the chain closed its leases without closing it", async () => {
    const { db } = await setup();

    const deployments = await db.execute(sql`SELECT owner, dseq, "createdHeight", "closedHeight" FROM legacy_compat.deployment ORDER BY dseq`);

    expect(deployments).toEqual([
      { owner: "akash1owner", dseq: "101", createdHeight: "1", closedHeight: null },
      { owner: "akash1owner", dseq: "102", createdHeight: "1", closedHeight: 4 },
      { owner: "akash1owner", dseq: "103", createdHeight: "1", closedHeight: 2 },
      { owner: "akash1owner", dseq: "104", createdHeight: "1", closedHeight: null }
    ]);
  });

  it("names a lease by its owner, dseq and provider address", async () => {
    const { db } = await setup();

    const leases = await db.execute(sql`
      SELECT owner, dseq, gseq, oseq, "providerAddress", "createdHeight", "closedHeight", "predictedClosedHeight", price, denom
      FROM legacy_compat.lease WHERE dseq = '102' ORDER BY oseq
    `);

    expect(leases).toEqual([
      {
        owner: "akash1owner",
        dseq: "102",
        gseq: 1,
        oseq: 1,
        providerAddress: "akash1provider",
        createdHeight: "1",
        closedHeight: "3",
        predictedClosedHeight: "50",
        price: 2.5,
        denom: "uact"
      },
      {
        owner: "akash1owner",
        dseq: "102",
        gseq: 1,
        oseq: 2,
        providerAddress: "akash1provider",
        createdHeight: "1",
        closedHeight: "4",
        predictedClosedHeight: "9223372036854775807",
        price: 2.5,
        denom: "uact"
      }
    ]);
  });

  it("lists a provider with its unset contact fields as empty strings, and its attributes one per row", async () => {
    const { db } = await setup();

    const providers = await db.execute(sql`SELECT owner, "hostUri", "createdHeight", email, website, "isOnline" FROM legacy_compat.provider`);
    const attributes = await db.execute(sql`SELECT provider, key, value FROM legacy_compat."providerAttribute" ORDER BY id`);

    expect(providers).toEqual([
      { owner: "akash1provider", hostUri: "https://provider.example:8443", createdHeight: 1, email: "", website: "", isOnline: null }
    ]);
    expect(attributes).toEqual([
      { provider: "akash1provider", key: "region", value: "us-west" },
      { provider: "akash1provider", key: "tier", value: "community" }
    ]);
  });

  it("lists each attribute an auditor signed under its own id", async () => {
    const { db } = await setup();

    const signatures = await db.execute(sql`SELECT provider, auditor, key, value FROM legacy_compat."providerAttributeSignature" ORDER BY key`);
    const ids = await db.execute(sql`SELECT DISTINCT id FROM legacy_compat."providerAttributeSignature"`);

    expect(signatures).toEqual([
      { provider: "akash1provider", auditor: "akash1owner", key: "region", value: "us-west" },
      { provider: "akash1provider", auditor: "akash1owner", key: "tier", value: "community" }
    ]);
    expect(ids).toHaveLength(2);
  });

  it("serves a validator's unset description fields as empty strings, as the legacy table held them", async () => {
    const { db } = await setup();

    const validators = await db.execute(sql`
      SELECT id, "operatorAddress", moniker, identity, website, description, "securityContact", "keybaseUsername" FROM legacy_compat.validator
    `);

    expect(validators).toEqual([
      {
        id: "akashvaloper1validator",
        operatorAddress: "akashvaloper1validator",
        moniker: "validator-one",
        identity: "",
        website: "",
        description: "",
        securityContact: "",
        keybaseUsername: null
      }
    ]);
  });

  it("lists each closed day with its first and last block, then the open day up to the aggregated block", async () => {
    const { db } = await setup();

    const days = await db.execute(sql`
      SELECT id, (date AT TIME ZONE 'UTC')::text AS "utcDate", "aktPrice", "firstBlockHeight", "lastBlockHeight", "lastBlockHeightYet"
      FROM legacy_compat.day ORDER BY date
    `);

    expect(days).toEqual([
      { id: "2026-08-11", utcDate: "2026-08-11 00:00:00", aktPrice: 2, firstBlockHeight: 1, lastBlockHeight: 2, lastBlockHeightYet: 2 },
      { id: "2026-08-12", utcDate: "2026-08-12 00:00:00", aktPrice: null, firstBlockHeight: 3, lastBlockHeight: 4, lastBlockHeightYet: 4 },
      { id: "2026-08-13", utcDate: "2026-08-13 00:00:00", aktPrice: 4, firstBlockHeight: 5, lastBlockHeight: null, lastBlockHeightYet: 5 }
    ]);
  });

  it("carries the network totals on the blocks that close a day and on the blocks whose totals are kept, and on no other", async () => {
    const { db } = await setup();

    const blocks = await db.execute(sql`
      SELECT height, hash, "dayId", "isProcessed", "totalTxCount", "activeLeaseCount", "activeProviderCount", "totalUAktSpent", "totalUActSpent", "totalUUsdSpent"
      FROM legacy_compat.block ORDER BY height
    `);

    expect(blocks).toEqual([
      block({ height: "1", hash: "AA01", dayId: "2026-08-11", totalTxCount: "3" }),
      block({
        height: "2",
        hash: "AA02",
        dayId: "2026-08-11",
        totalTxCount: "4",
        activeLeaseCount: 3,
        activeProviderCount: 0,
        totalUAktSpent: 2000000,
        totalUActSpent: 500000,
        totalUUsdSpent: 4500000
      }),
      block({
        height: "3",
        hash: "AA03",
        dayId: "2026-08-12",
        totalTxCount: "6",
        activeLeaseCount: 4,
        activeProviderCount: 1,
        totalUAktSpent: 2400000,
        totalUActSpent: 600000,
        totalUUsdSpent: 4600000
      }),
      block({
        height: "4",
        hash: "AA04",
        dayId: "2026-08-12",
        totalTxCount: "6",
        activeLeaseCount: 5,
        activeProviderCount: 0,
        totalUAktSpent: 3000000,
        totalUActSpent: 750000,
        totalUUsdSpent: 4750000
      }),
      block({
        height: "5",
        hash: "AA05",
        dayId: "2026-08-13",
        totalTxCount: "10",
        activeLeaseCount: 6,
        activeProviderCount: 1,
        totalUAktSpent: 3500000,
        totalUActSpent: 800000,
        totalUUsdSpent: 6800000
      }),
      block({ height: "6", hash: "AA06", dayId: "2026-08-13", totalTxCount: "11", isProcessed: false })
    ]);
  });

  it("carries the BME supply totals of the last block that changed them", async () => {
    const { db } = await setup();

    const blocks = await db.execute(
      sql`SELECT height, "vaultUakt", "totalUactMinted", "outstandingUact" FROM legacy_compat.block WHERE height IN (1, 2, 3) ORDER BY height`
    );

    expect(blocks).toEqual([
      { height: "1", vaultUakt: null, totalUactMinted: null, outstandingUact: null },
      { height: "2", vaultUakt: 100, totalUactMinted: 50, outstandingUact: 30 },
      { height: "3", vaultUakt: 100, totalUactMinted: 50, outstandingUact: 30 }
    ]);
  });

  function block(overrides: Record<string, unknown>) {
    return {
      isProcessed: true,
      activeLeaseCount: null,
      activeProviderCount: null,
      totalUAktSpent: null,
      totalUActSpent: null,
      totalUUsdSpent: null,
      ...overrides
    };
  }

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.execute(sql`TRUNCATE cosmos.accounts CASCADE`);
    await db.delete(BmeSupplyTotals);
    await db.delete(NetworkState);
    await db.delete(NetworkBlockTotals);
    await db.delete(NetworkRollups);
    await db.delete(DailyPrices);
    await db.delete(Blocks);
    await db.delete(Validators);
    await db.insert(Validators).values({ operatorAddress: "akashvaloper1validator", moniker: "validator-one" });

    const [owner, provider] = await db
      .insert(Accounts)
      .values([{ address: "akash1owner" }, { address: "akash1provider" }])
      .returning();
    await db.insert(Providers).values({
      ownerAccountId: provider.id,
      hostUri: "https://provider.example:8443",
      attributes: [
        { key: "region", value: "us-west" },
        { key: "tier", value: "community" }
      ],
      lastProcessedHeight: 1,
      createdHeight: 1
    });
    await db.insert(ProviderAuditSignatures).values([
      { ownerAccountId: provider.id, auditorAccountId: owner.id, key: "region", value: "us-west", height: 1 },
      { ownerAccountId: provider.id, auditorAccountId: owner.id, key: "tier", value: "community", height: 1 }
    ]);
    const deployments = await db
      .insert(Deployments)
      .values([
        buildDeployment(owner.id, "101", null),
        buildDeployment(owner.id, "102", null),
        buildDeployment(owner.id, "103", 2),
        buildDeployment(owner.id, "104", null)
      ])
      .returning();
    const groups = await db
      .insert(DeploymentGroups)
      .values(deployments.map(deployment => ({ deploymentId: deployment.id, gseq: 1 })))
      .returning();
    const lease = (dseq: string, oseq: number, closedHeight: number | null, predictedClosedHeight: string) => {
      const deployment = deployments.find(candidate => candidate.dseq === dseq)!;
      return {
        deploymentId: deployment.id,
        deploymentGroupId: groups.find(group => group.deploymentId === deployment.id)!.id,
        gseq: 1,
        oseq,
        providerAccountId: provider.id,
        price: "2.5",
        denom: "uact",
        predictedClosedHeight,
        createdHeight: 1,
        createdAt: new Date("2026-08-11T00:00:06Z"),
        closedHeight,
        cpuUnits: 0,
        gpuUnits: 0,
        memoryBytes: 0,
        ephemeralStorageBytes: 0,
        persistentStorageBytes: 0
      };
    };
    await db
      .insert(Leases)
      .values([lease("101", 1, null, "50"), lease("102", 1, 3, "50"), lease("102", 2, 4, "99999999999999999999"), lease("103", 1, 2, "50")]);

    await db.insert(Blocks).values(
      [
        { height: 1, datetime: "2026-08-11T00:00:06Z", txCount: 3 },
        { height: 2, datetime: "2026-08-11T23:59:58Z", txCount: 1 },
        { height: 3, datetime: "2026-08-12T00:00:04Z", txCount: 2 },
        { height: 4, datetime: "2026-08-12T23:59:57Z", txCount: 0 },
        { height: 5, datetime: "2026-08-13T00:00:03Z", txCount: 4 },
        { height: 6, datetime: "2026-08-13T00:00:09Z", txCount: 1 }
      ].map(({ height, datetime, txCount }) => ({
        height,
        datetime: new Date(datetime),
        hash: Buffer.from(`aa0${height}`, "hex"),
        parentHash: null,
        proposerAddress: "PROPOSER",
        txCount
      }))
    );
    await db.insert(DailyPrices).values([
      { date: "2026-08-11", denom: "uakt", price: "2" },
      { date: "2026-08-13", denom: "uakt", price: "4" }
    ]);
    await db.insert(NetworkRollups).values([
      buildRollup({
        date: "2026-08-11",
        closeHeight: 2,
        totalTxCount: 4,
        activeLeaseCount: 3,
        totalUaktSpent: "2000000",
        totalUactSpent: "500000",
        dailyUaktSpent: "2000000",
        dailyUactSpent: "500000",
        dailyUsdSpent: "4.5"
      }),
      buildRollup({
        date: "2026-08-12",
        closeHeight: 4,
        totalTxCount: 6,
        activeLeaseCount: 5,
        totalUaktSpent: "3000000",
        totalUactSpent: "750000",
        dailyUaktSpent: "1000000",
        dailyUactSpent: "250000",
        dailyUsdSpent: null
      })
    ]);
    await db.insert(NetworkState).values({ id: 1, lastAggregatedHeight: 5, lastAggregatedAt: new Date("2026-08-13T00:00:03Z") });
    await db
      .insert(NetworkBlockTotals)
      .values([
        buildBlockTotals({
          height: 3,
          datetime: new Date("2026-08-12T00:00:04Z"),
          totalTxCount: 6,
          activeLeaseCount: 4,
          totalUaktSpent: "2400000",
          totalUactSpent: "600000"
        }),
        buildBlockTotals({
          height: 5,
          datetime: new Date("2026-08-13T00:00:03Z"),
          totalTxCount: 10,
          activeLeaseCount: 6,
          totalUaktSpent: "3500000",
          totalUactSpent: "800000"
        })
      ]);
    await db
      .insert(BmeSupplyTotals)
      .values({ height: 2, vaultUakt: "100", totalUaktBurnedForUact: "70", totalUactMinted: "50", totalUactBurnedForUakt: "20", totalUaktReminted: "10" });

    return { db };
  }

  function buildDeployment(ownerAccountId: number, dseq: string, closedHeight: number | null) {
    return {
      ownerAccountId,
      dseq,
      denom: "uact",
      deposit: "0",
      balance: "0",
      withdrawnAmount: "0",
      lastProcessedHeight: 1,
      createdHeight: 1,
      createdAt: new Date("2026-08-11T00:00:06Z"),
      closedHeight,
      cpuUnits: 0,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }

  function buildBlockTotals(
    overrides: Pick<typeof NetworkBlockTotals.$inferInsert, "height" | "datetime" | "totalTxCount" | "activeLeaseCount" | "totalUaktSpent" | "totalUactSpent">
  ) {
    return {
      totalLeaseCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUusdcSpent: "0",
      ...overrides
    };
  }

  function buildRollup(
    overrides: Pick<
      typeof NetworkRollups.$inferInsert,
      "date" | "closeHeight" | "totalTxCount" | "activeLeaseCount" | "totalUaktSpent" | "totalUactSpent" | "dailyUaktSpent" | "dailyUactSpent" | "dailyUsdSpent"
    >
  ) {
    return {
      closeAt: new Date(`${overrides.date}T23:59:59Z`),
      totalLeaseCount: 0,
      dailyLeaseCount: 0,
      activeProviderCount: 0,
      activeCpuUnits: 0,
      activeGpuUnits: 0,
      activeMemoryBytes: 0,
      activeEphemeralStorageBytes: 0,
      activePersistentStorageBytes: 0,
      totalUusdcSpent: "0",
      dailyUusdcSpent: "0",
      ...overrides
    };
  }
});
