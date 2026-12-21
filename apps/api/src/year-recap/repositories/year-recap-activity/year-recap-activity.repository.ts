import { QueryTypes, Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import type { DeploymentsOnDay, RecapLease } from "@src/year-recap/lib/year-recap-summary/year-recap-summary";
import type { YearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";

/** The window as block heights, both inclusive, which is what the deployment, lease and bid indexes are built on. */
export interface HeightRange {
  fromHeight: number;
  toHeight: number;
}

export interface OwnerDeploymentCount {
  owner: string;
  deployments: number;
}

@singleton()
export class YearRecapActivityRepository {
  readonly #chainDb: Sequelize;

  constructor(@inject(CHAIN_DB) chainDb: Sequelize) {
    this.#chainDb = chainDb;
  }

  /** Answers nothing when the chain has no block in the window yet. */
  async findHeightRange({ from, to }: YearRecapWindow): Promise<HeightRange | undefined> {
    const [range] = await this.#chainDb.query<{ fromHeight: number | null; toHeight: number | null }>(
      `/* yearRecap:heightRange */
      SELECT MIN(b."height") AS "fromHeight", MAX(b."height") AS "toHeight"
      FROM block b
      WHERE b."datetime" >= :from AND b."datetime" < :to`,
      { type: QueryTypes.SELECT, replacements: { from, to } }
    );

    return range.fromHeight === null || range.toHeight === null ? undefined : { fromHeight: range.fromHeight, toHeight: range.toHeight };
  }

  /** Owners who created nothing in the range are left out. */
  async countDeploymentsPerOwner(owners: string[], range: HeightRange): Promise<OwnerDeploymentCount[]> {
    if (owners.length === 0) return [];

    return await this.#chainDb.query<OwnerDeploymentCount>(
      `/* yearRecap:deploymentsPerOwner */
      SELECT d."owner", COUNT(*)::int AS "deployments"
      FROM deployment d
      WHERE d."owner" IN (:owners)
        AND d."createdHeight" BETWEEN :fromHeight AND :toHeight
      GROUP BY d."owner"`,
      { type: QueryTypes.SELECT, replacements: { owners, ...range } }
    );
  }

  async countDeploymentsPerDay(owner: string, range: HeightRange): Promise<DeploymentsOnDay[]> {
    return await this.#chainDb.query<DeploymentsOnDay>(
      `/* yearRecap:deploymentsPerDay */
      SELECT to_char(b."datetime" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "date", COUNT(*)::int AS "deployments"
      FROM deployment d
      JOIN block b ON b."height" = d."createdHeight"
      WHERE d."owner" = :owner
        AND d."createdHeight" BETWEEN :fromHeight AND :toHeight
      GROUP BY 1
      ORDER BY 1`,
      { type: QueryTypes.SELECT, replacements: { owner, ...range } }
    );
  }

  async countBids(owner: string, range: HeightRange): Promise<number> {
    const [{ bids }] = await this.#chainDb.query<{ bids: number }>(
      `/* yearRecap:bids */
      SELECT COUNT(*)::int AS "bids"
      FROM bid
      WHERE bid."owner" = :owner
        AND bid."createdHeight" BETWEEN :fromHeight AND :toHeight`,
      { type: QueryTypes.SELECT, replacements: { owner, ...range } }
    );

    return bids;
  }

  /** Every lease that ran at some point in the range, including ones opened before it; a gpu is named by its model alone, as `h100/ram/80Gi` also asks for memory, and a wildcard names none. */
  async findLeases(owner: string, range: HeightRange): Promise<RecapLease[]> {
    const leases = await this.#chainDb.query<Omit<RecapLease, "memoryBytes" | "storageBytes"> & { memoryBytes: string; storageBytes: string }>(
      `/* yearRecap:leases */
      SELECT l."dseq"::text AS "dseq",
        l."providerAddress",
        p."ipCountry" AS "country",
        opened."datetime" AS "createdAt",
        closed."datetime" AS "closedAt",
        l."cpuUnits",
        l."gpuUnits",
        l."memoryQuantity" AS "memoryBytes",
        (l."ephemeralStorageQuantity" + l."persistentStorageQuantity") AS "storageBytes",
        COALESCE(
          (
            SELECT array_agg(DISTINCT lower(split_part(r."gpuModel", '/', 1)))
            FROM "deploymentGroupResource" r
            WHERE r."deploymentGroupId" = l."deploymentGroupId"
              AND r."gpuUnits" > 0
              AND r."gpuModel" IS NOT NULL
              AND split_part(r."gpuModel", '/', 1) NOT IN ('', '*')
          ),
          ARRAY[]::varchar[]
        ) AS "gpuModels"
      FROM lease l
      JOIN block opened ON opened."height" = l."createdHeight"
      LEFT JOIN block closed ON closed."height" = l."closedHeight"
      LEFT JOIN provider p ON p."owner" = l."providerAddress"
      WHERE l."owner" = :owner
        AND l."createdHeight" <= :toHeight
        AND (l."closedHeight" IS NULL OR l."closedHeight" >= :fromHeight)`,
      { type: QueryTypes.SELECT, replacements: { owner, ...range } }
    );

    return leases.map(lease => ({
      ...lease,
      country: lease.country || null,
      memoryBytes: Number(lease.memoryBytes),
      storageBytes: Number(lease.storageBytes)
    }));
  }
}
