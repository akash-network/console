import { Lease } from "@akashnetwork/database/dbSchemas/akash";
import { col, FindOptions, fn, Op, QueryTypes, Sequelize, WhereOptions } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { ActiveLeaseRate, DrainingDeploymentLeaseSource } from "@src/deployment/types/draining-deployment";

export interface DrainingDeploymentOutput {
  dseq: number;
  owner: string;
  denom: string;
  blockRate: number;
  predictedClosedHeight: number;
  closedHeight?: number;
  isClosed?: boolean;
  /** Set on chain deployments the lease query returned nothing for, whose zero block rate makes them unfundable. */
  hasNoLease?: boolean;
}

export interface ActiveLeaseOnProvider {
  owner: string;
  dseq: string;
  providerAddress: string;
}

export interface LatestLease {
  owner: string;
  dseq: string;
  gseq: number;
  oseq: number;
  provider: string;
  price: { denom: string; amount: string };
  isClosed: boolean;
}

export interface ProviderLeaseCount {
  providerAddress: string;
  leaseCount: number;
  activeLeaseCount: number;
}

export interface LivePricePerDeployment {
  dseq: string;
  denom: string;
  price: number;
}

export interface DatabaseLeaseListParams {
  owner?: string;
  dseq?: string;
  gseq?: number;
  oseq?: number;
  provider?: string;
  state?: string;
  skip?: number;
  limit?: number;
  key?: string;
  countTotal?: boolean;
  reverse?: boolean;
}

export interface GpuLeasePrice {
  deploymentId: string;
  providerAddress: string;
  gseq: number;
  oseq: number;
  price: number;
  denom: string;
  gpuUnits: number;
  dayId: string;
  createdAt: Date;
}

export interface OwnerSpend {
  owner: string;
  uusdSpent: number;
}

export type LeasePage = { rows: Lease[]; total: number } | { rows: Lease[]; hasNextPage: boolean };

@singleton()
export class LeaseRepository implements DrainingDeploymentLeaseSource {
  readonly #chainDb: Sequelize;

  constructor(@inject(CHAIN_DB) chainDb: Sequelize) {
    this.#chainDb = chainDb;
  }

  /** Healthy leases come back too, because deciding a deployment is fully dark takes seeing the leases a dark-only filter would drop. */
  async findActiveLeasesOfDeploymentsOnProviders(providers: string[]): Promise<ActiveLeaseOnProvider[]> {
    if (providers.length === 0) return [];

    return await this.#chainDb.query<ActiveLeaseOnProvider>(
      `/* lease:activeOnProviders */
      SELECT l."owner", l."dseq"::text AS "dseq", l."providerAddress"
      FROM lease l
      WHERE l."closedHeight" IS NULL
        AND (l."owner", l."dseq") IN (
          SELECT dark."owner", dark."dseq"
          FROM lease dark
          WHERE dark."providerAddress" IN (:providers)
            AND dark."closedHeight" IS NULL
        )`,
      { type: QueryTypes.SELECT, replacements: { providers } }
    );
  }

  /** The newest lease of every placement, whether or not it is closed; a closed deployment has none left worth knowing. */
  async findLatestLeasesOf(deployments: { owner: string; dseq: string }[]): Promise<LatestLease[]> {
    if (deployments.length === 0) return [];

    const leases = await this.#chainDb.query<Omit<LatestLease, "price"> & { denom: string; amount: string }>(
      `/* lease:latestOfDeployments */
      SELECT DISTINCT ON (l."owner", l."dseq", l."gseq")
        l."owner", l."dseq"::text AS "dseq", l."gseq", l."oseq", l."providerAddress" AS "provider",
        l."denom", l."price"::text AS "amount", l."closedHeight" IS NOT NULL AS "isClosed"
      FROM lease l
      JOIN deployment d ON d."id" = l."deploymentId"
      WHERE d."closedHeight" IS NULL
        AND (l."owner", l."dseq"::text) IN (:deployments)
      ORDER BY l."owner", l."dseq", l."gseq", l."oseq" DESC`,
      { type: QueryTypes.SELECT, replacements: { deployments: deployments.map(({ owner, dseq }) => [owner, dseq]) } }
    );

    return leases.map(({ denom, amount, ...lease }) => ({ ...lease, price: { denom, amount } }));
  }

  /** The deployments of these owners that hold a live lease on a group asking for a gpu, which is the only set worth reading hardware for. */
  async findLiveGpuLeaseDeployments(owners: string[]): Promise<Array<{ owner: string; dseq: string }>> {
    if (owners.length === 0) return [];

    return await this.#chainDb.query<{ owner: string; dseq: string }>(
      `/* lease:liveGpuDeployments */
      SELECT DISTINCT l."owner", l."dseq"::text AS "dseq"
      FROM lease l
      JOIN "deploymentGroupResource" r ON r."deploymentGroupId" = l."deploymentGroupId"
      WHERE l."closedHeight" IS NULL
        AND r."gpuUnits" > 0
        AND l."owner" IN (:owners)`,
      { type: QueryTypes.SELECT, replacements: { owners } }
    );
  }

  /** A lease stops counting at its close or at the height its escrow was predicted to run out, whichever came first, which is how the indexer's spend totals count it. */
  async sumSpendByOwnerBetweenHeights({
    firstHeight,
    lastHeight,
    aktPrice,
    owner
  }: {
    firstHeight: number;
    lastHeight: number;
    aktPrice: number;
    owner?: string;
  }): Promise<OwnerSpend[]> {
    return await this.#chainDb.query<OwnerSpend>(
      `/* lease:spendByOwnerBetweenHeights */
      SELECT counted."owner", SUM(counted."blockCount" * counted."uusdPerBlock")::float AS "uusdSpent"
      FROM (
        SELECT
          l."owner",
          LEAST(
            CASE
              WHEN l."closedHeight" IS NULL THEN l."predictedClosedHeight"
              WHEN l."predictedClosedHeight" > l."createdHeight" THEN LEAST(l."closedHeight", l."predictedClosedHeight")
              ELSE l."closedHeight"
            END,
            :lastHeight + 1
          ) - GREATEST(l."createdHeight", :firstHeight) AS "blockCount",
          CASE WHEN l."denom" = 'uakt' THEN l."price" * :aktPrice ELSE l."price" END AS "uusdPerBlock"
        FROM lease l
        WHERE l."createdHeight" <= :lastHeight
          AND (l."closedHeight" IS NULL OR l."closedHeight" > :firstHeight)
          ${owner ? `AND l."owner" = :owner` : ""}
      ) counted
      WHERE counted."blockCount" > 0
      GROUP BY counted."owner"`,
      { type: QueryTypes.SELECT, replacements: { firstHeight, lastHeight, aktPrice, owner } }
    );
  }

  async findGpuLeasePricesOfDeployments(deploymentIds: string[]): Promise<GpuLeasePrice[]> {
    if (deploymentIds.length === 0) return [];

    return await this.#chainDb.query<GpuLeasePrice>(
      `/* lease:gpuPricesOfDeployments */
      SELECT l."deploymentId", l."providerAddress", l."gseq", l."oseq", l."price", l."denom", l."gpuUnits", b."dayId", b."datetime" AS "createdAt"
      FROM lease l
      JOIN block b ON b."height" = l."createdHeight"
      WHERE l."deploymentId" IN (:deploymentIds)
        AND l."gpuUnits" > 0`,
      { type: QueryTypes.SELECT, replacements: { deploymentIds } }
    );
  }

  async countLeasesPerProvider(owner: string): Promise<ProviderLeaseCount[]> {
    return await this.#chainDb.query<ProviderLeaseCount>(
      `/* lease:countPerProvider */
      SELECT l."providerAddress",
        COUNT(*)::int AS "leaseCount",
        (COUNT(*) FILTER (WHERE l."closedHeight" IS NULL))::int AS "activeLeaseCount"
      FROM lease l
      WHERE l."owner" = :owner
      GROUP BY l."providerAddress"`,
      { type: QueryTypes.SELECT, replacements: { owner } }
    );
  }

  /** A lease a provider is reclaiming still bills, so it counts as live until the indexer sees it close. */
  async sumLivePricesPerDeployment(owner: string): Promise<LivePricePerDeployment[]> {
    return await this.#chainDb.query<LivePricePerDeployment>(
      `/* lease:livePricePerDeployment */
      SELECT l."dseq"::text AS "dseq", l."denom", SUM(l."price")::double precision AS "price"
      FROM lease l
      WHERE l."owner" = :owner
        AND l."closedHeight" IS NULL
      GROUP BY l."dseq", l."denom"`,
      { type: QueryTypes.SELECT, replacements: { owner } }
    );
  }

  /** Every active lease of a single deployment, so a close can re-check that all of them are still dark before it broadcasts. */
  async findActiveLeasesOfDeployment(owner: string, dseq: string): Promise<ActiveLeaseOnProvider[]> {
    return await this.#chainDb.query<ActiveLeaseOnProvider>(
      `/* lease:activeOfDeployment */
      SELECT l."owner", l."dseq"::text AS "dseq", l."providerAddress"
      FROM lease l
      WHERE l."closedHeight" IS NULL
        AND l."owner" = :owner
        AND l."dseq" = :dseq`,
      { type: QueryTypes.SELECT, replacements: { owner, dseq } }
    );
  }

  async findOneByDseqAndOwner(dseq: string, owner: string): Promise<DrainingDeploymentOutput | null> {
    const leases = await Lease.findAll({
      where: { dseq, owner },
      attributes: ["dseq", "owner", "denom", [fn("min", col("predictedClosedHeight")), "predictedClosedHeight"], [fn("sum", col("price")), "blockRate"]],
      group: ["dseq", "owner", "denom"],
      raw: true
    });

    if (leases.length) {
      return leases[0] as unknown as DrainingDeploymentOutput;
    }

    return null;
  }

  /**
   * Finds multiple draining deployments by dseqs and owner from the database.
   * Filters by closure height, aggregates lease data by summing block rates (price)
   * and taking minimum predicted closure height and closed height.
   * This implementation assumes that denom is always the same for managed wallets
   * for which these methods are used, allowing direct summation of price values.
   *
   * @param closureHeight - The block height threshold for filtering draining deployments
   * @param owner - Owner address
   * @param dseqs - Array of deployment sequence numbers to filter by
   * @returns Array of draining deployment outputs
   */
  async findManyByDseqAndOwner(closureHeight: number, owner: string, dseqs: string[]): Promise<DrainingDeploymentOutput[]> {
    if (!dseqs.length) return [];

    const leaseOrLeases = await Lease.findAll({
      where: {
        predictedClosedHeight: { [Op.lte]: closureHeight },
        owner,
        dseq: { [Op.in]: dseqs }
      },
      attributes: [
        "dseq",
        "owner",
        "denom",
        [fn("min", col("predictedClosedHeight")), "predictedClosedHeight"],
        [fn("min", col("closedHeight")), "closedHeight"],
        [fn("sum", col("price")), "blockRate"]
      ],
      group: ["dseq", "owner", "denom"],
      raw: true
    });

    if (Array.isArray(leaseOrLeases)) {
      return leaseOrLeases as unknown as DrainingDeploymentOutput[];
    }

    if (leaseOrLeases && typeof leaseOrLeases === "object") {
      return [leaseOrLeases as unknown as DrainingDeploymentOutput];
    }

    return [];
  }

  /** Counts every lease the indexer has not seen close, including ones a provider is reclaiming, which the RPC source leaves out. */
  async findActiveLeaseRates(owner: string, dseqs: string[]): Promise<ActiveLeaseRate[]> {
    if (!dseqs.length) return [];

    const leases = await Lease.findAll({
      where: {
        owner,
        dseq: { [Op.in]: dseqs },
        closedHeight: { [Op.is]: null }
      },
      attributes: ["dseq", [fn("sum", col("price")), "blockRate"]],
      group: ["dseq"],
      raw: true
    });

    return (leases as unknown as Array<{ dseq: string; blockRate: string | number }>).map(lease => ({
      dseq: String(lease.dseq),
      blockRate: Number(lease.blockRate)
    }));
  }

  /** Every lease of a page of deployments in one read rather than one per deployment, open or closed, in the order the chain keys them. */
  async findByDeployments({ owner, dseqs }: { owner: string; dseqs: string[] }): Promise<Lease[]> {
    if (!dseqs.length) return [];

    return await Lease.findAll({
      where: { owner, dseq: { [Op.in]: dseqs } },
      order: [
        ["dseq", "ASC"],
        ["gseq", "ASC"],
        ["oseq", "ASC"],
        ["providerAddress", "ASC"],
        ["bseq", "ASC"]
      ]
    });
  }

  /**
   * Finds leases with pagination support and optional filtering.
   * Supports filtering by owner, dseq, gseq, oseq, provider, and state.
   * Includes associated deployment data in the results.
   *
   * @param params - Query parameters for filtering and pagination
   * @returns The page of lease rows, with the total count when `countTotal` is set and whether a next page exists otherwise
   */
  async findLeasesWithPagination(params: DatabaseLeaseListParams): Promise<LeasePage> {
    const { skip = 0, limit = 100, key, owner, dseq, gseq, oseq, provider, state, reverse = false, countTotal = true } = params;

    const whereConditions: WhereOptions = {};

    if (owner) {
      whereConditions.owner = owner;
    }
    if (dseq) {
      whereConditions.dseq = dseq;
    }
    if (gseq !== undefined) {
      whereConditions.gseq = gseq;
    }
    if (oseq !== undefined) {
      whereConditions.oseq = oseq;
    }
    if (provider) {
      whereConditions.providerAddress = provider;
    }
    if (state) {
      if (state === "active") {
        whereConditions.closedHeight = null;
      } else if (state === "closed") {
        whereConditions.closedHeight = { [Op.ne]: null };
      }
    }

    const query: FindOptions = {
      where: whereConditions,
      offset: key ? parseInt(key, 10) || 0 : skip,
      order: reverse ? [["createdHeight", "DESC"]] : [["createdHeight", "ASC"]],
      include: [
        {
          model: Lease.associations.deployment.target,
          as: "deployment",
          required: false
        }
      ]
    };

    if (countTotal) {
      const { count, rows } = await Lease.findAndCountAll({ ...query, limit });
      return { rows: rows as Lease[], total: count };
    }

    const rows = await Lease.findAll({ ...query, limit: limit + 1 });
    return { rows: rows.slice(0, limit), hasNextPage: rows.length > limit };
  }
}
