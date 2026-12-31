import type { SQL } from "drizzle-orm";
import { and, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import { Accounts, Deployments, Leases, Providers } from "@src/db/schema";
import type { LegacyDatabase } from "@src/parity/legacy-db";
import type { CheckResult, Mismatch, ParityCheck } from "@src/parity/report";
import type { ChainDatabase } from "@src/providers/db.provider";

interface EntitySet {
  name: string;
  v2: { table: PgTable; createdHeight: PgColumn; closedHeight: PgColumn; counted: SQL; compared?: SQL };
  legacyCountAt: (legacy: LegacyDatabase, height: number) => Promise<number>;
}

/** Mainnet deployments whose lease the legacy indexer closed at a `MsgCloseDeployment` the akash-node v1.0 keeper discarded, while the chain kept the lease open, so their leases are left out of both counts. */
export const DEPLOYMENTS_WHOSE_CLOSE_THE_CHAIN_DISCARDED = [
  "akash1493srvwnltaqmh4zzamxkxss50qrpjdvlfv3su/24052628",
  "akash1awm5el0cd5jsd95r885clryfnnjrjx06583l5z/23585949",
  "akash1kvvvpf4829jd03g85uq0pdet5cy72y2gd6c4gm/24233993",
  "akash1w4p04az0ducc38qgayzyjnkltgpj5md8gulu5s/23941841",
  "akash1w4p04az0ducc38qgayzyjnkltgpj5md8gulu5s/24018548"
];

const LEASES_BOTH_SIDES_CAN_AGREE_ON = sql`${Leases.deploymentId} NOT IN (
  SELECT ${Deployments.id}
  FROM ${Deployments}
  INNER JOIN ${Accounts} ON ${Accounts.id} = ${Deployments.ownerAccountId}
  WHERE ${inArray(sql`${Accounts.address} || '/' || ${Deployments.dseq}::text`, DEPLOYMENTS_WHOSE_CLOSE_THE_CHAIN_DISCARDED)}
)`;

function legacyLeasesBothSidesCanAgreeOn(legacy: LegacyDatabase) {
  return legacy`owner || '/' || dseq NOT IN ${legacy(DEPLOYMENTS_WHOSE_CLOSE_THE_CHAIN_DISCARDED)}`;
}

/** The legacy indexer closes a deployment when its last lease closes and the chain keeps it open, so deployments are counted through their open leases, which both sides define alike. */
const ENTITY_SETS: EntitySet[] = [
  {
    name: "deployments with an open lease",
    v2: {
      table: Leases,
      createdHeight: Leases.createdHeight,
      closedHeight: Leases.closedHeight,
      counted: sql`DISTINCT ${Leases.deploymentId}`,
      compared: LEASES_BOTH_SIDES_CAN_AGREE_ON
    },
    legacyCountAt: (legacy, height) =>
      legacyCount(
        legacy`SELECT count(DISTINCT "deploymentId")::int AS count FROM lease WHERE "createdHeight" <= ${height} AND ("closedHeight" IS NULL OR "closedHeight" > ${height}) AND ${legacyLeasesBothSidesCanAgreeOn(legacy)}`
      )
  },
  {
    name: "leases",
    v2: { table: Leases, createdHeight: Leases.createdHeight, closedHeight: Leases.closedHeight, counted: sql`*`, compared: LEASES_BOTH_SIDES_CAN_AGREE_ON },
    legacyCountAt: (legacy, height) =>
      legacyCount(
        legacy`SELECT count(*)::int AS count FROM lease WHERE "createdHeight" <= ${height} AND ("closedHeight" IS NULL OR "closedHeight" > ${height}) AND ${legacyLeasesBothSidesCanAgreeOn(legacy)}`
      )
  },
  {
    name: "providers",
    v2: { table: Providers, createdHeight: Providers.createdHeight, closedHeight: Providers.deletedHeight, counted: sql`*` },
    legacyCountAt: (legacy, height) =>
      legacyCount(
        legacy`SELECT count(*)::int AS count FROM provider WHERE "createdHeight" <= ${height} AND ("deletedHeight" IS NULL OR "deletedHeight" > ${height})`
      )
  }
];

/** How many leases, deployments holding one and providers were open at each fixed height on both systems: a lifecycle check that does not depend on either tip. */
export class ActiveSetsCheck implements ParityCheck {
  readonly name = "active-sets";
  readonly #db: ChainDatabase;
  readonly #legacy: LegacyDatabase;
  readonly #heights: number[];

  constructor(db: ChainDatabase, legacy: LegacyDatabase, heights: number[]) {
    this.#db = db;
    this.#legacy = legacy;
    this.#heights = heights;
  }

  async run(): Promise<CheckResult> {
    if (this.#heights.length === 0) {
      return { name: this.name, status: "skipped", summary: "no heights configured", mismatches: [] };
    }

    const mismatches: Mismatch[] = [];
    for (const height of this.#heights) {
      for (const set of ENTITY_SETS) {
        const [expected, actual] = await Promise.all([set.legacyCountAt(this.#legacy, height), this.#v2CountAt(set, height)]);
        if (expected !== actual) {
          mismatches.push({ subject: `${set.name}@${height}`, expected, actual });
        }
      }
    }

    return {
      name: this.name,
      status: mismatches.length === 0 ? "pass" : "fail",
      summary: `${ENTITY_SETS.length} entity sets ${mismatches.length === 0 ? "agree" : `compared, ${mismatches.length} differences`} at heights ${this.#heights.join(", ")}`,
      mismatches
    };
  }

  async #v2CountAt(set: EntitySet, height: number): Promise<number> {
    const [row] = await this.#db
      .select({ count: sql<number>`count(${set.v2.counted})::int` })
      .from(set.v2.table)
      .where(and(lte(set.v2.createdHeight, height), or(isNull(set.v2.closedHeight), sql`${set.v2.closedHeight} > ${height}`), set.v2.compared));
    return row.count;
  }
}

async function legacyCount(query: Promise<{ count: number }[]>): Promise<number> {
  const [row] = await query;
  return row.count;
}
