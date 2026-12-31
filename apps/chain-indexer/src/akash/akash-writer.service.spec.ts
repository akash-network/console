import type { SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AkashBlockChanges, AkashChangeBody } from "@src/akash/akash-changes";
import { AkashWriter } from "@src/akash/akash-writer.service";
import { decFromInt } from "@src/akash/dec";
import { INSERT_CHUNK_SIZE } from "@src/db/insert-chunk-size";
import { Bids, DeploymentEvents, DeploymentGroupResources, DeploymentGroups, Deployments, Leases } from "@src/db/schema";
import type { EnvConfig } from "@src/providers/app-config.provider";
import type { ChainTransaction } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

const OWNER = "akash1owner";
const PROVIDER = "akash1prov";
const KEY = { owner: OWNER, dseq: "42" };
const LEASE_KEY = { ...KEY, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER };
const BLOCK_TIME = new Date("2026-08-13T00:00:00Z");
const ACCOUNT_IDS = new Map([
  [OWNER, 7],
  [PROVIDER, 8]
]);

describe(AkashWriter.name, () => {
  it("does nothing for blocks without akash changes", async () => {
    const { writer, tx, inserts, selects } = setup();

    const { networkDeltas } = await writer.write(tx, [block(100, [])], ACCOUNT_IDS);

    expect(inserts).toEqual([]);
    expect(selects).toEqual([]);
    expect(networkDeltas).toEqual([]);
  });

  it("persists a full lifecycle batch as one consistent set of rows", async () => {
    const { writer, tx, inserts, upserts } = setup();

    const { networkDeltas } = await writer.write(
      tx,
      [block(100, [create(), bidCreated("10")]), block(110, [{ kind: "leaseCreated", key: LEASE_KEY }]), block(200, [{ kind: "deploymentClosed", key: KEY }])],
      ACCOUNT_IDS
    );

    const [deploymentRow] = rowsFor(inserts, Deployments);
    expect(deploymentRow).toMatchObject({
      ownerAccountId: 7,
      dseq: "42",
      denom: "uakt",
      deposit: "5000000",
      balance: "4999100",
      withdrawnAmount: "900",
      blockRate: "0",
      lastWithdrawHeight: 200,
      lastProcessedHeight: 200,
      createdHeight: 100,
      closedHeight: 200,
      closeReason: "close_message",
      cpuUnits: 2000
    });

    expect(rowsFor(inserts, DeploymentGroups)).toEqual([{ deploymentId: 1, gseq: 1, state: "open", closedHeight: null }]);
    expect(rowsFor(inserts, DeploymentGroupResources)).toEqual([
      expect.objectContaining({ deploymentGroupId: 2, idx: 0, count: 2, cpuUnits: 1000, price: "1" })
    ]);
    expect(rowsFor(inserts, Bids)).toEqual([
      expect.objectContaining({ deploymentId: 1, providerAccountId: 8, price: "10", state: "closed", closedHeight: 200 })
    ]);
    expect(rowsFor(inserts, Leases)).toEqual([
      expect.objectContaining({
        deploymentId: 1,
        deploymentGroupId: 2,
        providerAccountId: 8,
        price: "10",
        withdrawnAmount: "900",
        createdHeight: 110,
        closedHeight: 200,
        cpuUnits: 2000
      })
    ]);
    expect(rowsFor(inserts, DeploymentEvents).map(row => [row.type, row.height, row.ordinal])).toEqual([
      ["created", 100, 0],
      ["bid_created", 100, 1],
      ["lease_created", 110, 0],
      ["closed", 200, 0]
    ]);

    const deploymentUpsert = upserts.find(upsert => upsert.table === Deployments);
    expect(whereSql(deploymentUpsert?.config.setWhere as SQL)).toContain('excluded.last_processed_height >= "akash"."deployments"."last_processed_height"');

    expect(networkDeltas).toEqual([
      expect.objectContaining({
        height: 110,
        leasesCreated: 1,
        activeLeaseDelta: 1,
        cpuUnitsDelta: 2000,
        rateDeltaByDenom: new Map([["uakt", decFromInt(10)]])
      }),
      expect.objectContaining({ height: 200, activeLeaseDelta: -1, cpuUnitsDelta: -2000, rateDeltaByDenom: new Map([["uakt", decFromInt(-10)]]) })
    ]);
  });

  it("skips flushing entirely when every block is at or below the stored watermark", async () => {
    const { writer, tx, inserts } = setup({
      deployments: [deploymentRow({ lastProcessedHeight: 500 })]
    });

    const { networkDeltas } = await writer.write(tx, [block(400, [{ kind: "deploymentDeposited", key: KEY, amount: "10", depositor: null }])], ACCOUNT_IDS);

    expect(inserts).toEqual([]);
    expect(networkDeltas).toEqual([]);
  });

  it("ignores provider changes entirely", async () => {
    const { writer, tx, inserts, selects, logger } = setup();

    const { networkDeltas } = await writer.write(
      tx,
      [block(100, [{ kind: "providerCreated", owner: OWNER, hostUri: "https://x", email: null, website: null, attributes: [] }])],
      ACCOUNT_IDS
    );

    expect(inserts).toEqual([]);
    expect(selects).toEqual([]);
    expect(networkDeltas).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs orphan references without aborting the batch", async () => {
    const { writer, tx, logger, inserts } = setup();

    await writer.write(tx, [block(100, [{ kind: "leaseWithdrawn", key: LEASE_KEY }])], ACCOUNT_IDS);

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "AKASH_ORPHAN_REFERENCE", count: 1 }));
    expect(inserts).toEqual([]);
  });

  it("applies new blocks on top of loaded state", async () => {
    const { writer, tx, inserts } = setup({
      deployments: [deploymentRow({ lastProcessedHeight: 110, lastWithdrawHeight: 110, balance: "1000.000000000000000000" })],
      leases: [leaseRow()]
    });

    await writer.write(tx, [block(150, [{ kind: "leaseWithdrawn", key: LEASE_KEY }])], ACCOUNT_IDS);

    const [row] = rowsFor(inserts, Deployments);
    expect(row).toMatchObject({ balance: "600", withdrawnAmount: "400", lastWithdrawHeight: 150, lastProcessedHeight: 150 });
    const [lease] = rowsFor(inserts, Leases);
    expect(lease).toMatchObject({ withdrawnAmount: "400" });
  });

  it("settles in whole units from the network's v1.1.0 upgrade height", async () => {
    const { writer, tx, inserts } = setup({ network: "sandbox" });

    await writer.write(
      tx,
      [
        block(747_190, [create(), bidCreated("1.7")]),
        block(747_196, [{ kind: "leaseCreated", key: LEASE_KEY }]),
        block(747_200, [{ kind: "leaseWithdrawn", key: LEASE_KEY }])
      ],
      ACCOUNT_IDS
    );

    expect(rowsFor(inserts, Leases)).toEqual([expect.objectContaining({ withdrawnAmount: "6", balance: "0" })]);
    expect(rowsFor(inserts, Deployments)).toEqual([expect.objectContaining({ balance: "4999994" })]);
  });

  it("keeps fractional accrual at those heights on a network that upgrades later", async () => {
    const { writer, tx, inserts } = setup({ network: "mainnet" });

    await writer.write(
      tx,
      [
        block(747_190, [create(), bidCreated("1.7")]),
        block(747_196, [{ kind: "leaseCreated", key: LEASE_KEY }]),
        block(747_200, [{ kind: "leaseWithdrawn", key: LEASE_KEY }])
      ],
      ACCOUNT_IDS
    );

    expect(rowsFor(inserts, Leases)).toEqual([expect.objectContaining({ withdrawnAmount: "6", balance: "0.8" })]);
    expect(rowsFor(inserts, Deployments)).toEqual([expect.objectContaining({ balance: "4999993.2" })]);
  });

  it("rewrites the close of an overdrawn deployment, lease and bid at the block of the chain's later close events", async () => {
    const overdrawTime = new Date("2026-08-12T23:00:00Z");
    const { writer, tx, inserts } = setup({
      deployments: [
        deploymentRow({
          lastProcessedHeight: 300,
          lastWithdrawHeight: 300,
          balance: "0.000000000000000000",
          withdrawnAmount: "1000.000000000000000000",
          closedHeight: 300,
          closedAt: overdrawTime,
          closeReason: "overdrawn"
        })
      ],
      bids: [bidRow({ state: "closed", closedHeight: 300, closedBySettlement: true })],
      leases: [{ ...leaseRow(), withdrawnAmount: "1000.000000000000000000", closedHeight: 300, closedAt: overdrawTime, closedBySettlement: true }]
    });

    const { networkDeltas } = await writer.write(
      tx,
      [
        block(409, [
          { kind: "deploymentClosedEvent", key: KEY },
          { kind: "leaseClosedEvent", key: KEY, gseq: 1, oseq: 1, bseq: 0, provider: PROVIDER }
        ])
      ],
      ACCOUNT_IDS
    );

    expect(rowsFor(inserts, Deployments)).toEqual([
      expect.objectContaining({
        closedHeight: 409,
        closedAt: BLOCK_TIME,
        closeReason: "overdrawn",
        balance: "0",
        withdrawnAmount: "1000",
        lastProcessedHeight: 409
      })
    ]);
    expect(rowsFor(inserts, Leases)).toEqual([
      expect.objectContaining({ closedHeight: 409, closedAt: BLOCK_TIME, withdrawnAmount: "1000", closedBySettlement: false })
    ]);
    expect(rowsFor(inserts, Bids)).toEqual([expect.objectContaining({ state: "closed", closedHeight: 409, closedBySettlement: false })]);
    expect(rowsFor(inserts, DeploymentEvents)).toEqual([
      expect.objectContaining({ height: 409, type: "closed", details: { reason: "overdrawn", overdrawnAtHeight: 300 } })
    ]);
    expect(networkDeltas).toEqual([]);
  });

  it("stores which lease and bid the settlement closed at an overdraw", async () => {
    const { writer, tx, inserts, upserts } = setup({
      deployments: [deploymentRow({ lastProcessedHeight: 110, lastWithdrawHeight: 110 })],
      bids: [bidRow({})],
      leases: [leaseRow()]
    });

    await writer.write(tx, [block(300, [{ kind: "leaseWithdrawn", key: LEASE_KEY }])], ACCOUNT_IDS);

    expect(rowsFor(inserts, Leases)).toEqual([expect.objectContaining({ closedHeight: 300, closedBySettlement: true })]);
    expect(rowsFor(inserts, Bids)).toEqual([expect.objectContaining({ closedHeight: 300, closedBySettlement: true })]);
    const [leaseUpdates, bidUpdates] = [Leases, Bids].map(table => upserts.find(candidate => candidate.table === table)?.config.set as Record<string, SQL>);
    expect(whereSql(leaseUpdates.closedBySettlement)).toBe("excluded.closed_by_settlement");
    expect(whereSql(leaseUpdates.closedAt)).toBe("excluded.closed_at");
    expect(whereSql(bidUpdates.closedBySettlement)).toBe("excluded.closed_by_settlement");
    expect(whereSql(bidUpdates.closedHeight)).toBe("excluded.closed_height");
  });

  it("stores a lease's payment as left open when the lease closes in a block that already settled the deployment", async () => {
    const { writer, tx, inserts, upserts } = setup({
      network: "sandbox",
      deployments: [deploymentRow({ lastProcessedHeight: 1_000_000, lastWithdrawHeight: 1_000_000 })],
      leases: [leaseRow()]
    });

    await writer.write(
      tx,
      [
        block(1_000_050, [
          { kind: "leaseWithdrawn", key: LEASE_KEY },
          { kind: "leaseClosed", key: LEASE_KEY }
        ])
      ],
      ACCOUNT_IDS
    );

    expect(rowsFor(inserts, Leases)).toEqual([expect.objectContaining({ closedHeight: 1_000_050, paymentLeftOpen: true, withdrawnAmount: "500" })]);
    const leaseUpsert = upserts.find(upsert => upsert.table === Leases);
    expect(whereSql((leaseUpsert?.config.set as Record<string, SQL>).paymentLeftOpen)).toBe("excluded.payment_left_open");
  });

  it("pays a stored payment left open what it accrued since, when its deployment closes", async () => {
    const { writer, tx, inserts } = setup({
      network: "sandbox",
      deployments: [deploymentRow({ lastProcessedHeight: 1_000_000, lastWithdrawHeight: 1_000_000 })],
      leases: [{ ...leaseRow(), closedHeight: 1_000_000, closedAt: BLOCK_TIME, paymentLeftOpen: true }]
    });

    await writer.write(tx, [block(1_000_010, [{ kind: "deploymentClosed", key: KEY }])], ACCOUNT_IDS);

    expect(rowsFor(inserts, Leases)).toEqual([expect.objectContaining({ closedHeight: 1_000_000, paymentLeftOpen: false, withdrawnAmount: "100" })]);
    expect(rowsFor(inserts, Deployments)).toEqual([expect.objectContaining({ balance: "900", closedHeight: 1_000_010 })]);
  });

  it("records the last lease close on a deployment the chain leaves open after closing all of its leases", async () => {
    const { writer, tx, inserts } = setup({
      deployments: [deploymentRow({ lastProcessedHeight: 110, lastWithdrawHeight: 110, deposit: "1000000", balance: "1000000.000000000000000000" })],
      leases: [leaseRow(), { ...leaseRow(), oseq: 2, closedHeight: 130, closedAt: BLOCK_TIME }]
    });

    await writer.write(tx, [block(150, [{ kind: "leaseClosed", key: LEASE_KEY }])], ACCOUNT_IDS);

    expect(rowsFor(inserts, Deployments)).toEqual([expect.objectContaining({ closedHeight: null, leasesClosedHeight: 150 })]);
  });

  it("records no lease close while one of the deployment's leases is still open", async () => {
    const { writer, tx, inserts } = setup({
      deployments: [deploymentRow({ lastProcessedHeight: 110, lastWithdrawHeight: 110, deposit: "1000000", balance: "1000000.000000000000000000" })],
      leases: [leaseRow(), { ...leaseRow(), oseq: 2 }]
    });

    await writer.write(tx, [block(150, [{ kind: "leaseClosed", key: LEASE_KEY }])], ACCOUNT_IDS);

    expect(rowsFor(inserts, Deployments)).toEqual([expect.objectContaining({ closedHeight: null, leasesClosedHeight: null })]);
  });

  it("records no lease close on a deployment that closed itself or never had a lease", async () => {
    const { writer, tx, inserts } = setup();

    await writer.write(
      tx,
      [
        block(100, [create(), { ...create(), key: { owner: OWNER, dseq: "43" } }, bidCreated("10")]),
        block(110, [{ kind: "leaseCreated", key: LEASE_KEY }]),
        block(200, [{ kind: "deploymentClosed", key: KEY }])
      ],
      ACCOUNT_IDS
    );

    expect(rowsFor(inserts, Deployments)).toEqual([
      expect.objectContaining({ dseq: "42", closedHeight: 200, leasesClosedHeight: null }),
      expect.objectContaining({ dseq: "43", closedHeight: null, leasesClosedHeight: null })
    ]);
  });

  it("splits the deployments, groups, bids and leases of a batch into statements that stay within the insert limit", async () => {
    const { writer, tx, inserts } = setup();
    const dseqs = Array.from({ length: INSERT_CHUNK_SIZE + 1 }, (_, index) => String(index + 1));

    await writer.write(
      tx,
      [
        block(
          100,
          dseqs.flatMap(dseq => [
            { ...create(), key: { owner: OWNER, dseq } },
            { ...bidCreated("10"), key: { ...LEASE_KEY, dseq } }
          ])
        ),
        block(
          110,
          dseqs.map(dseq => ({ kind: "leaseCreated", key: { ...LEASE_KEY, dseq } }))
        )
      ],
      ACCOUNT_IDS
    );

    for (const table of [Deployments, DeploymentGroups, Bids, Leases]) {
      expect(inserts.filter(insert => insert.table === table).map(insert => insert.rows.length)).toEqual([INSERT_CHUNK_SIZE, 1]);
    }
    const leases = rowsFor(inserts, Leases);
    expect(new Set(leases.map(lease => lease.deploymentId)).size).toBe(INSERT_CHUNK_SIZE + 1);
    expect(new Set(leases.map(lease => lease.deploymentGroupId)).size).toBe(INSERT_CHUNK_SIZE + 1);
  });

  it("updates only the columns that change after creation when a row already exists", async () => {
    const { writer, tx, upserts } = setup();
    const leaseOrBidKey = ["deployment_id", "gseq", "oseq", "bseq", "provider_account_id"];

    await writer.write(tx, [block(100, [create(), bidCreated("10")]), block(110, [{ kind: "leaseCreated", key: LEASE_KEY }])], ACCOUNT_IDS);

    expect(conflictClause(upserts, Deployments)).toEqual({
      target: ["owner_account_id", "dseq"],
      set: {
        denom: "excluded.denom",
        deposit: "excluded.deposit",
        balance: "excluded.balance",
        withdrawnAmount: "excluded.withdrawn_amount",
        blockRate: "excluded.block_rate",
        lastWithdrawHeight: "excluded.last_withdraw_height",
        lastProcessedHeight: "excluded.last_processed_height",
        closedHeight: "excluded.closed_height",
        closedAt: "excluded.closed_at",
        closeReason: "excluded.close_reason",
        leasesClosedHeight: "excluded.leases_closed_height"
      }
    });
    expect(conflictClause(upserts, DeploymentGroups)).toEqual({
      target: ["deployment_id", "gseq"],
      set: { state: "excluded.state", closedHeight: "excluded.closed_height" }
    });
    expect(conflictClause(upserts, Bids)).toEqual({
      target: leaseOrBidKey,
      set: {
        price: "excluded.price",
        denom: "excluded.denom",
        state: "excluded.state",
        createdHeight: "excluded.created_height",
        closedHeight: "excluded.closed_height",
        closedBySettlement: "excluded.closed_by_settlement"
      }
    });
    expect(conflictClause(upserts, Leases)).toEqual({
      target: leaseOrBidKey,
      set: {
        balance: "excluded.balance",
        withdrawnAmount: "excluded.withdrawn_amount",
        unsettledAmount: "excluded.unsettled_amount",
        paymentLeftOpen: "excluded.payment_left_open",
        predictedClosedHeight: "excluded.predicted_closed_height",
        closedHeight: "excluded.closed_height",
        closedAt: "excluded.closed_at",
        closedBySettlement: "excluded.closed_by_settlement"
      }
    });
  });

  it("re-selects the deployment id when a guarded upsert returns no row", async () => {
    const { writer, tx, inserts } = setup({ returningEmpty: true });

    await writer.write(tx, [block(100, [create(), bidCreated("10")]), block(110, [{ kind: "leaseCreated", key: LEASE_KEY }])], ACCOUNT_IDS);

    const [lease] = rowsFor(inserts, Leases);
    expect(lease).toMatchObject({ deploymentId: 1 });
  });

  function setup(input?: {
    deployments?: Record<string, unknown>[];
    groups?: Record<string, unknown>[];
    bids?: Record<string, unknown>[];
    leases?: Record<string, unknown>[];
    returningEmpty?: boolean;
    network?: EnvConfig["NETWORK"];
  }) {
    const inserts: { table: unknown; rows: Record<string, unknown>[] }[] = [];
    const upserts: { table: unknown; config: Record<string, SQL | unknown> }[] = [];
    const selects: unknown[] = [];
    let nextId = 1;
    let deploymentSelects = 0;

    const deployments = input?.deployments ?? [];
    const rowsByTable = new Map<unknown, Record<string, unknown>[]>([
      [Deployments, deployments],
      [DeploymentGroups, input?.groups ?? (deployments.length > 0 ? [{ id: 2, deploymentId: 1, gseq: 1, state: "open", closedHeight: null }] : [])],
      [Bids, input?.bids ?? []],
      [Leases, input?.leases ?? []]
    ]);

    const selectChain = (table: unknown) => {
      if (table === Deployments) {
        deploymentSelects++;
        if (input?.returningEmpty && deploymentSelects === 2) {
          rowsByTable.set(
            Deployments,
            rowsFor(inserts, Deployments).map((row, index) => ({ id: index + 1, ...row }))
          );
        }
      }
      const rows = rowsByTable.get(table) ?? providerAccountRows(table);
      const chain = {
        where: () => chain,
        orderBy: () => chain,
        innerJoin: () => chain,
        for: () => chain,
        then: (resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve(rows).then(resolve, reject)
      };
      return chain;
    };

    const providerAccountRows = (table: unknown) => {
      void table;
      return [
        { id: 7, address: OWNER },
        { id: 8, address: PROVIDER }
      ];
    };

    const tx = {
      insert: (table: unknown) => ({
        values: (rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const rowArray = Array.isArray(rows) ? rows : [rows];
          inserts.push({ table, rows: rowArray });
          const returning = () => Promise.resolve(input?.returningEmpty && table === Deployments ? [] : rowArray.map(row => ({ id: nextId++, ...row })));
          return Object.assign(Promise.resolve(), {
            returning,
            onConflictDoNothing: () => Object.assign(Promise.resolve(), { returning }),
            onConflictDoUpdate: (config: Record<string, unknown>) => {
              upserts.push({ table, config });
              return Object.assign(Promise.resolve(), { returning });
            }
          });
        }
      }),
      select: (fields?: unknown) => {
        selects.push(fields);
        return { from: (table: unknown) => selectChain(table) };
      }
    };

    const logger = mock<LoggerService>();
    const config = mock<EnvConfig>({ NETWORK: input?.network ?? "sandbox" });
    return { writer: new AkashWriter(logger, config), tx: tx as unknown as ChainTransaction, inserts, upserts, selects, logger };
  }

  function deploymentRow(overrides: Record<string, unknown>) {
    return {
      id: 1,
      ownerAccountId: 7,
      dseq: "42",
      denom: "uakt",
      deposit: "1000",
      balance: "1000.000000000000000000",
      withdrawnAmount: "0.000000000000000000",
      blockRate: "10.000000000000000000",
      lastWithdrawHeight: null,
      lastProcessedHeight: 100,
      createdHeight: 100,
      createdAt: BLOCK_TIME,
      closedHeight: null,
      closedAt: null,
      closeReason: null,
      cpuUnits: 2000,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0,
      ...overrides
    };
  }

  function leaseRow() {
    return {
      deploymentId: 1,
      deploymentGroupId: 2,
      gseq: 1,
      oseq: 1,
      bseq: 0,
      providerAccountId: 8,
      price: "10.000000000000000000",
      denom: "uakt",
      balance: "0.000000000000000000",
      withdrawnAmount: "0.000000000000000000",
      unsettledAmount: "0.000000000000000000",
      paymentLeftOpen: false,
      predictedClosedHeight: "210",
      createdHeight: 110,
      createdAt: BLOCK_TIME,
      closedHeight: null,
      closedAt: null,
      closedBySettlement: false,
      cpuUnits: 2000,
      gpuUnits: 0,
      memoryBytes: 0,
      ephemeralStorageBytes: 0,
      persistentStorageBytes: 0
    };
  }

  function bidRow(overrides: Record<string, unknown>) {
    return {
      deploymentId: 1,
      gseq: 1,
      oseq: 1,
      bseq: 0,
      providerAccountId: 8,
      price: "10.000000000000000000",
      denom: "uakt",
      state: "active",
      createdHeight: 100,
      closedHeight: null,
      closedBySettlement: false,
      ...overrides
    };
  }

  function block(height: number, bodies: AkashChangeBody[]): AkashBlockChanges {
    return { height, datetime: BLOCK_TIME, changes: bodies.map((body, index) => ({ ...body, txIndex: 0, msgIndex: index })) };
  }

  function create(): AkashChangeBody {
    return {
      kind: "deploymentCreated",
      key: KEY,
      denom: "uakt",
      deposit: "5000000",
      depositor: null,
      groups: [
        {
          gseq: 1,
          resources: [
            {
              count: 2,
              cpuUnits: 1000,
              gpuUnits: 0,
              gpuVendor: null,
              gpuModel: null,
              memoryBytes: 0,
              ephemeralStorageBytes: 0,
              persistentStorageBytes: 0,
              price: "1",
              priceDenom: "uakt"
            }
          ]
        }
      ]
    };
  }

  function bidCreated(price: string): AkashChangeBody {
    return { kind: "bidCreated", key: LEASE_KEY, price, priceDenom: "uakt" };
  }

  function rowsFor(inserts: { table: unknown; rows: Record<string, unknown>[] }[], table: unknown): Record<string, unknown>[] {
    return inserts.filter(insert => insert.table === table).flatMap(insert => insert.rows);
  }

  function conflictClause(upserts: { table: unknown; config: Record<string, SQL | unknown> }[], table: unknown) {
    const config = upserts.find(upsert => upsert.table === table)?.config as { target: PgColumn[]; set: Record<string, SQL> };
    return {
      target: config.target.map(column => column.name),
      set: Object.fromEntries(Object.entries(config.set).map(([column, value]) => [column, whereSql(value)]))
    };
  }

  function whereSql(where: SQL): string {
    return new PgDialect().sqlToQuery(where).sql;
  }
});
