import { Block } from "@akashnetwork/database/dbSchemas";
import { AkashMessage, Deployment, DeploymentGroup, DeploymentGroupResource, Lease } from "@akashnetwork/database/dbSchemas/akash";
import { Day, Transaction } from "@akashnetwork/database/dbSchemas/base";
import { createOtelLogger } from "@akashnetwork/logging/otel";
import { FindAndCountOptions, FindOptions, literal, Op, QueryTypes, type Sequelize, WhereOptions } from "sequelize";
import { inject, singleton } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { ChainIndexerDelegationService } from "@src/chain-indexer/services/delegation/chain-indexer-delegation.service";
import {
  ChainIndexerGpuDeploymentBidsService,
  type IndexedGpuDeployment
} from "@src/chain-indexer/services/gpu-deployment-bids/chain-indexer-gpu-deployment-bids.service";
import { containsPattern } from "@src/core/lib/like-pattern/like-pattern";

export interface GpuDeploymentBid {
  height: number;
  type: string;
  data: Uint8Array;
  block: { dayId: string; datetime: Date };
  transaction: { hash: string };
}

export interface GpuDeploymentWithBids {
  id: string;
  owner: string;
  relatedMessages: GpuDeploymentBid[];
}

export interface StaleDeploymentsOptions {
  staleBeforeHeight: number;
  owners: string[];
}

export interface ProviderCleanupOptions {
  owner: string;
  provider: string;
}

export interface DeploymentsBeforeCutoffOptions {
  owner: string;
  cutoffHeight: number;
}

/** Both dates are inclusive calendar days, as the usage history window defines them. */
export interface DeploymentActivityWindow {
  startDate: string;
  endDate: string;
}

/** A missing height would bind as NULL and match nothing, so anything but a plain integer is refused before the query runs. */
function asHeight(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`Expected a block height, received ${value}`);
  }
  return value;
}

function startOfDayAfter(date: string) {
  const dayAfter = new Date(`${date}T00:00:00.000Z`);
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
  return dayAfter;
}

export interface DatabaseDeploymentListParams {
  owner?: string;
  state?: "active" | "closed";
  skip?: number;
  limit?: number;
  key?: string;
  countTotal?: boolean;
  reverse?: boolean;
}

export interface StaleDeploymentsOutput {
  dseq: string;
}

export interface StaleDeployment extends StaleDeploymentsOutput {
  owner: string;
}

export interface DeploymentKey {
  owner: string;
  dseq: string;
}

export interface DeploymentClosureState extends DeploymentKey {
  isClosed: boolean;
}

export interface DeploymentLeaseState extends DeploymentKey {
  hasLease: boolean;
  hasOpenLease: boolean;
}

export interface OwnerHeightSpan {
  owner: string;
  firstHeight: number;
  lastHeight: number;
}

export interface GpuDeploymentActivity {
  latestGpuDeploymentCreatedAt: Date | null;
  hasOpenDeployment: boolean;
}

export interface GpuDeploymentOwner {
  owner: string;
  latestGpuDeploymentCreatedAt: Date;
}

/** Keeps a deployment whose dseq contains `dseqContaining` or that `dseqs` names, which is how a name matched elsewhere reaches this table. */
export interface ClosedDeploymentSearch {
  dseqContaining: string;
  dseqs: string[];
}

export interface ClosedDeploymentPageQuery {
  owner: string;
  skip: number;
  limit: number;
  reverse: boolean;
  search?: ClosedDeploymentSearch;
}

/** The search is optional, so a null pattern turns its whole condition off rather than the query being assembled from pieces. */
const CLOSED_DEPLOYMENTS_OF_OWNER = `
  FROM deployment d
  WHERE d."owner" = $1
    AND d."closedHeight" IS NOT NULL
    AND ($2::text IS NULL OR d."dseq" LIKE $2 OR d."dseq" = ANY($3::text[]))`;

const logger = createOtelLogger({ context: "DeploymentRepository" });

function utcDayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

@singleton()
export class DeploymentRepository {
  readonly #chainDb: Sequelize;
  readonly #chainIndexerDelegation: ChainIndexerDelegationService;
  readonly #chainIndexerGpuDeploymentBids: ChainIndexerGpuDeploymentBidsService;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    @inject(ChainIndexerDelegationService) chainIndexerDelegation: ChainIndexerDelegationService,
    @inject(ChainIndexerGpuDeploymentBidsService) chainIndexerGpuDeploymentBids: ChainIndexerGpuDeploymentBidsService
  ) {
    this.#chainDb = chainDb;
    this.#chainIndexerDelegation = chainIndexerDelegation;
    this.#chainIndexerGpuDeploymentBids = chainIndexerGpuDeploymentBids;
  }

  /** A deployment the indexer holds no row for is left out rather than reported open, so a caller can tell "still running" from "not indexed". */
  async findClosureStates(deployments: DeploymentKey[]): Promise<DeploymentClosureState[]> {
    if (deployments.length === 0) return [];

    return await this.#chainDb.query<DeploymentClosureState>(
      `/* deployment:closureStatesByOwnerAndDseq */
      SELECT d."owner", d."dseq", d."closedHeight" IS NOT NULL AS "isClosed"
      FROM deployment d
      JOIN unnest($1::text[], $2::text[]) AS t(owner, dseq)
        ON d."owner" = t.owner AND d."dseq" = t.dseq`,
      {
        bind: [deployments.map(deployment => deployment.owner), deployments.map(deployment => deployment.dseq)],
        type: QueryTypes.SELECT
      }
    );
  }

  /** Whether each indexed deployment ever had a lease and still has one open; like {@link findClosureStates}, a deployment the indexer holds no row for is left out. */
  async findLeaseStates(deployments: DeploymentKey[]): Promise<DeploymentLeaseState[]> {
    if (deployments.length === 0) return [];

    return await this.#chainDb.query<DeploymentLeaseState>(
      `/* deployment:leaseStatesByOwnerAndDseq */
      SELECT d."owner", d."dseq",
        EXISTS (SELECT 1 FROM lease l WHERE l."deploymentId" = d."id") AS "hasLease",
        EXISTS (SELECT 1 FROM lease l WHERE l."deploymentId" = d."id" AND l."closedHeight" IS NULL) AS "hasOpenLease"
      FROM deployment d
      JOIN unnest($1::text[], $2::text[]) AS t(owner, dseq)
        ON d."owner" = t.owner AND d."dseq" = t.dseq`,
      {
        bind: [deployments.map(deployment => deployment.owner), deployments.map(deployment => deployment.dseq)],
        type: QueryTypes.SELECT
      }
    );
  }

  /** Keeps the spans in which their owner created a deployment, first and last height included, which is when a wallet draws on its deposit limit. */
  async findSpansWithDeployment<T extends OwnerHeightSpan>(spans: T[]): Promise<T[]> {
    if (spans.length === 0) return [];

    const rows = await this.#chainDb.query<{ index: number }>(
      `/* deployment:spansWithDeployment */
      SELECT (s.ordinal - 1)::int AS "index"
      FROM unnest($1::text[], $2::int[], $3::int[]) WITH ORDINALITY AS s(owner, first_height, last_height, ordinal)
      WHERE EXISTS (
        SELECT 1 FROM deployment d
        WHERE d."owner" = s.owner AND d."createdHeight" >= s.first_height AND d."createdHeight" <= s.last_height
      )
      ORDER BY s.ordinal`,
      {
        bind: [spans.map(span => span.owner), spans.map(span => asHeight(span.firstHeight)), spans.map(span => asHeight(span.lastHeight))],
        type: QueryTypes.SELECT
      }
    );

    return rows.map(({ index }) => spans[index]);
  }

  /** A deployment counts as a gpu one only once a lease gave it a gpu, and it is dated by the block that created the deployment. */
  async findGpuDeploymentActivity(owners: string[]): Promise<GpuDeploymentActivity> {
    if (owners.length === 0) return { latestGpuDeploymentCreatedAt: null, hasOpenDeployment: false };

    const [activity] = await this.#chainDb.query<{ latestGpuDeploymentCreatedAt: Date | string | null; hasOpenDeployment: boolean }>(
      `/* deployment:gpuActivityByOwners */
      SELECT
        (
          SELECT MAX(b."datetime")
          FROM deployment d
          JOIN block b ON b."height" = d."createdHeight"
          WHERE d."owner" = ANY($1::text[])
            AND EXISTS (SELECT 1 FROM lease l WHERE l."deploymentId" = d."id" AND l."gpuUnits" > 0)
        ) AS "latestGpuDeploymentCreatedAt",
        EXISTS (SELECT 1 FROM deployment d WHERE d."owner" = ANY($1::text[]) AND d."closedHeight" IS NULL) AS "hasOpenDeployment"`,
      { bind: [owners], type: QueryTypes.SELECT }
    );

    return {
      latestGpuDeploymentCreatedAt: activity.latestGpuDeploymentCreatedAt === null ? null : new Date(activity.latestGpuDeploymentCreatedAt),
      hasOpenDeployment: activity.hasOpenDeployment
    };
  }

  /** Starts from the first block of the window, so the created-height index bounds the scan instead of every deployment's block. */
  async findGpuDeploymentOwnersSince(since: Date): Promise<GpuDeploymentOwner[]> {
    const owners = await this.#chainDb.query<{ owner: string; latestGpuDeploymentCreatedAt: Date | string }>(
      `/* deployment:gpuDeploymentOwnersSince */
      SELECT d."owner" AS "owner", MAX(b."datetime") AS "latestGpuDeploymentCreatedAt"
      FROM deployment d
      JOIN block b ON b."height" = d."createdHeight"
      WHERE d."createdHeight" >= (SELECT MIN(first_block."height") FROM block first_block WHERE first_block."datetime" >= $1::timestamptz)
        AND EXISTS (SELECT 1 FROM lease l WHERE l."deploymentId" = d."id" AND l."gpuUnits" > 0)
      GROUP BY d."owner"`,
      { bind: [since.toISOString()], type: QueryTypes.SELECT }
    );

    return owners.map(({ owner, latestGpuDeploymentCreatedAt }) => ({ owner, latestGpuDeploymentCreatedAt: new Date(latestGpuDeploymentCreatedAt) }));
  }

  async findByOwnerAndDseq(owner: string, dseq: string): Promise<Deployment | null> {
    return await Deployment.findOne({
      where: { owner, dseq }
    });
  }

  async countByOwnerAndState(owner: string, state: "active" | "closed"): Promise<number> {
    return await Deployment.count({ where: { owner, closedHeight: state === "active" ? null : { [Op.ne]: null } } });
  }

  async countActiveByOwner(owner: string, window?: DeploymentActivityWindow): Promise<number> {
    if (!window) {
      return await this.countByOwnerAndState(owner, "active");
    }

    return await Deployment.count({
      where: {
        owner,
        "$createdBlock.datetime$": { [Op.lt]: startOfDayAfter(window.endDate) },
        [Op.or]: [{ closedHeight: null }, { "$closedBlock.datetime$": { [Op.gte]: window.startDate } }]
      },
      include: [
        { model: Block, as: "createdBlock" },
        { model: Block, as: "closedBlock" }
      ]
    });
  }

  /** Owners reach the query as one array rather than one call each, so a sweep costs a query per batch instead of a query per wallet. */
  async findStaleDeployments(options: StaleDeploymentsOptions): Promise<StaleDeployment[]> {
    if (options.owners.length === 0) return [];

    const staleBeforeHeight = asHeight(options.staleBeforeHeight);

    return await this.#chainDb.query<StaleDeployment>(
      `/* deployment:staleByOwners */
      SELECT d."owner", d."dseq"
      FROM deployment d
      JOIN unnest($1::text[]) AS o(owner) ON d."owner" = o.owner
      WHERE d."closedHeight" IS NULL
        AND d."createdHeight" < $2
        AND NOT EXISTS (
          SELECT 1 FROM lease live
          WHERE live."deploymentId" = d."id" AND live."closedHeight" IS NULL
        )
        AND COALESCE((SELECT MAX(last."closedHeight") FROM lease last WHERE last."deploymentId" = d."id"), 0) < $2`,
      {
        bind: [options.owners, staleBeforeHeight],
        type: QueryTypes.SELECT
      }
    );
  }

  async findDeploymentsForProvider(options: ProviderCleanupOptions): Promise<StaleDeploymentsOutput[]> {
    const deployments = await Deployment.findAll({
      attributes: ["dseq"],
      where: {
        owner: options.owner,
        closedHeight: null
      },
      include: [
        {
          model: Lease,
          attributes: [],
          required: true,
          where: {
            providerAddress: options.provider
          }
        }
      ],
      raw: true
    });

    return deployments ? (deployments as unknown as StaleDeploymentsOutput[]) : [];
  }

  /** Once a page from chain-indexer has been yielded a failure is passed on, since falling back then would yield its deployments twice. */
  async *findAllWithGpuResources(options: { minHeight: number; chunkSize?: number }): AsyncGenerator<GpuDeploymentWithBids> {
    if (!this.#chainIndexerDelegation.isEnabled("gpuDeploymentBids")) {
      yield* this.#findAllLegacyWithGpuResources(options);
      return;
    }

    const pages = this.#chainIndexerGpuDeploymentBids.listPages(options.minHeight);
    let firstPage: IteratorResult<IndexedGpuDeployment[]>;
    try {
      firstPage = await pages.next();
    } catch (error) {
      logger.error({ event: "CHAIN_INDEXER_DELEGATION_FAILED", endpoint: "gpuDeploymentBids", error });
      if (this.#chainIndexerDelegation.isChainIndexerOnly("gpuDeploymentBids")) throw error;
      yield* this.#findAllLegacyWithGpuResources(options);
      return;
    }

    for (let page = firstPage; !page.done; page = await pages.next()) {
      yield* await this.#withChainDbIds(page.value);
    }
  }

  /** Callers join these deployments and their bids to leases and days by the chain database's own ids, which chain-indexer does not know. */
  async #withChainDbIds(deployments: IndexedGpuDeployment[]): Promise<GpuDeploymentWithBids[]> {
    if (deployments.length === 0) return [];

    const rows = await Deployment.findAll({
      attributes: ["id", "owner", "dseq"],
      where: { [Op.or]: deployments.map(({ owner, dseq }) => ({ owner, dseq })) },
      raw: true
    });
    const idByKey = new Map(rows.map(row => [`${row.owner}/${row.dseq}`, row.id]));
    const bidDays = [...new Set(deployments.flatMap(({ bids }) => bids.map(bid => utcDayOf(bid.placedAt))))];
    const days = bidDays.length
      ? await Day.findAll({ attributes: ["id", "date"], where: { date: { [Op.in]: bidDays.map(day => new Date(day)) } }, raw: true })
      : [];
    const dayIdByDay = new Map(days.map(day => [utcDayOf(new Date(day.date)), day.id]));

    return deployments.flatMap(({ owner, dseq, bids }) => {
      const id = idByKey.get(`${owner}/${dseq}`);
      if (!id) return [];

      return [
        {
          id,
          owner,
          relatedMessages: bids.map(bid => ({
            height: bid.height,
            type: bid.type,
            data: bid.data,
            block: { dayId: dayIdByDay.get(utcDayOf(bid.placedAt)) ?? "", datetime: bid.placedAt },
            transaction: { hash: bid.txHash }
          }))
        }
      ];
    });
  }

  async *#findAllLegacyWithGpuResources(options: { minHeight: number; chunkSize?: number }): AsyncGenerator<GpuDeploymentWithBids> {
    const BID_TYPES = ["/akash.market.v1beta4.MsgCreateBid", "/akash.market.v1beta5.MsgCreateBid"];
    const chunkSize = options.chunkSize ?? 1000;
    // A non-positive chunkSize would make `batch.length < chunkSize` never break on an empty
    // result and then dereference batch[-1] for the cursor. chunkSize is internal/test-only, so
    // treat a bad value as a programmer error.
    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new Error("findAllWithGpuResources: chunkSize must be a positive integer");
    }
    // Keyset cursor over (createdHeight, id) — the leading columns of the existing
    // `deployment_created_height_closed_height` index, so each chunk is an index scan
    // (no full `deployment` seq scan) and we never prefetch the whole ID list.
    let cursor: { createdHeight: number; id: string } | undefined;

    while (true) {
      const batch = await Deployment.findAll({
        attributes: ["id", "owner", "createdHeight"],
        where: {
          [Op.and]: [
            { createdHeight: { [Op.gte]: options.minHeight } },
            ...(cursor
              ? [
                  {
                    [Op.or]: [{ createdHeight: { [Op.gt]: cursor.createdHeight } }, { createdHeight: cursor.createdHeight, id: { [Op.gt]: cursor.id } }]
                  }
                ]
              : []),
            // Express the single-GPU membership as a non-fanning EXISTS instead of an
            // INNER JOIN: a deployment with >1 matching resource must still be yielded once.
            // Correlates on the main query's "deployment" alias (lowercase, matching the SQL
            // Sequelize emits for this model).
            literal(`EXISTS (
              SELECT 1
              FROM "deploymentGroup" dg
              JOIN "deploymentGroupResource" dgr ON dgr."deploymentGroupId" = dg."id"
              WHERE dg."deploymentId" = "deployment"."id" AND dgr."gpuUnits" = 1
            )`)
          ]
        },
        include: [
          {
            model: AkashMessage,
            as: "relatedMessages",
            // Load bids in a dedicated query keyed on the indexed relatedDeploymentId instead of
            // joining inline. This keeps the main query a pure indexed deployment scan, so LIMIT
            // counts deployments and the keyset cursor stays exact. Joining inline would make
            // LIMIT count joined message rows and a non-bid deployment in the window could shorten
            // a chunk and end paging early.
            separate: true,
            attributes: ["height", "data", "type"],
            where: {
              type: { [Op.in]: BID_TYPES },
              height: { [Op.gte]: options.minHeight }
            },
            include: [
              { model: Block, attributes: ["height", "dayId", "datetime"], required: true },
              { model: Transaction, attributes: ["hash"], required: true }
            ]
          }
        ],
        order: [
          ["createdHeight", "ASC"],
          ["id", "ASC"]
        ] as [string, "ASC" | "DESC"][],
        limit: chunkSize
      });

      for (const deployment of batch) {
        yield deployment;
      }

      if (batch.length < chunkSize) break;
      const last = batch[batch.length - 1];
      cursor = { createdHeight: last.createdHeight, id: last.id };
    }
  }

  async findByIdWithGroups(owner: string, dseq: string): Promise<Deployment | null> {
    return await Deployment.findOne({
      where: { owner, dseq },
      include: [
        {
          model: DeploymentGroup,
          include: [
            {
              model: DeploymentGroupResource,
              separate: true
            }
          ]
        }
      ]
    });
  }

  /** The page and its count come from one statement, so they always agree; only a page past the end needs a second read to be counted. */
  async findClosedPage({ owner, skip, limit, reverse, search }: ClosedDeploymentPageQuery): Promise<{ deployments: Deployment[]; total: number }> {
    const filter = [owner, search ? containsPattern(search.dseqContaining) : null, search?.dseqs ?? []];
    const page = await this.#chainDb.query<{ id: string; total: number }>(
      `/* deployment:closedPageByOwner */
      SELECT d."id", (COUNT(*) OVER ())::int AS "total"
      ${CLOSED_DEPLOYMENTS_OF_OWNER}
      ORDER BY d."dseq"::numeric ${reverse ? "DESC" : "ASC"}
      LIMIT $4 OFFSET $5`,
      { bind: [...filter, limit, skip], type: QueryTypes.SELECT }
    );

    if (page.length === 0) {
      return { deployments: [], total: skip > 0 ? await this.#countClosed(filter) : 0 };
    }

    return { deployments: await this.#findWithGroupsInOrder(page.map(row => row.id)), total: page[0].total };
  }

  async #countClosed(filter: unknown[]): Promise<number> {
    const [{ total }] = await this.#chainDb.query<{ total: number }>(
      `/* deployment:closedCountByOwner */
      SELECT COUNT(*)::int AS "total"
      ${CLOSED_DEPLOYMENTS_OF_OWNER}`,
      { bind: filter, type: QueryTypes.SELECT }
    );

    return total;
  }

  async #findWithGroupsInOrder(ids: string[]): Promise<Deployment[]> {
    const deployments = await Deployment.findAll({
      where: { id: ids },
      include: [{ model: DeploymentGroup, include: [{ model: DeploymentGroupResource, separate: true }] }]
    });
    const byId = new Map(deployments.map(deployment => [deployment.id, deployment]));

    return ids.flatMap(id => byId.get(id) ?? []);
  }

  async findDeploymentsWithPagination(params: DatabaseDeploymentListParams): Promise<{ count: number; rows: Deployment[] }> {
    const { owner, state, skip = 0, limit = 100, key, countTotal = true, reverse = false } = params;

    const whereClause: WhereOptions = {};
    if (owner) {
      whereClause.owner = owner;
    }
    if (state === "active") {
      whereClause.closedHeight = null;
    } else if (state === "closed") {
      whereClause.closedHeight = { [Op.ne]: null };
    }

    const offset = key ? parseInt(key, 10) || 0 : skip;

    const queryOptions: FindAndCountOptions = {
      where: whereClause,
      include: [
        {
          model: DeploymentGroup,
          include: [
            {
              model: DeploymentGroupResource,
              separate: true
            }
          ]
        }
      ],
      offset,
      limit,
      order: [["createdHeight", reverse ? "DESC" : "ASC"]] as [string, "ASC" | "DESC"][],
      distinct: true
    };

    if (countTotal) {
      return await Deployment.findAndCountAll(queryOptions);
    } else {
      const rows = await Deployment.findAll(queryOptions as FindOptions);
      return { count: 0, rows };
    }
  }
}
