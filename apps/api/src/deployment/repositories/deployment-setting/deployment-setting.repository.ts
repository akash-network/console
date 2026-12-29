import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import createError from "http-errors";
import chunk from "lodash/chunk";
import { singleton } from "tsyringe";

import { isOnDemandWallet, UserWallets, WalletSetting } from "@src/billing/model-schemas";
import type { UserWalletOutput } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { assertBatchSize } from "@src/core/lib/batch-size/batch-size";
import { containsPattern } from "@src/core/lib/like-pattern/like-pattern";
import { type ApiPgDatabase, type ApiPgTables, InjectPg, InjectPgTable } from "@src/core/providers";
import { OrgScopedRepository } from "@src/core/repositories/org-scoped.repository";
import { type ApiTransaction, TxService } from "@src/core/services";
import { ExecutionContextService } from "@src/core/services/execution-context/execution-context.service";
import { mergeLeaseGpuOffers } from "@src/deployment/lib/lease-gpu-offers/lease-gpu-offers";
import { mergeLeaseGpuReadings } from "@src/deployment/lib/lease-gpu-readings/lease-gpu-readings";
import { DeploymentSettings, type GpuProbeSource, type LeaseGpuOffer, type LeaseGpuReading } from "@src/deployment/model-schemas";
import { NVIDIA_DRIVER_VERSION } from "@src/gpu/lib/cuda-version/cuda-version";
import { writtenForTeamBy } from "@src/organization/lib/team-records/team-records";
import { OrganizationMembers, type OrganizationRole, ProjectMembers, Projects } from "@src/organization/model-schemas";
import { Organizations, type OrganizationType } from "@src/organization/model-schemas/organization/organization.schema";
import { Users } from "@src/user/model-schemas";

type Table = ApiPgTables["DeploymentSettings"];
export type DeploymentSettingsInput = Partial<Table["$inferInsert"]>;
export type DeploymentSettingsDbOutput = Table["$inferSelect"];
export type DeploymentSettingsOutput = Omit<DeploymentSettingsDbOutput, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
};

type FilerId = DeploymentSettingsDbOutput["userId"];

export type DeploymentTenancy = Pick<DeploymentSettingsDbOutput, "projectId"> & { organizationId: string; organizationType: OrganizationType };
export type RecentNvidiaDriver = { driverVersion: string; lastSeenDate: string };

export type DeploymentLocation = { organizationId: string; organizationSlug: string; projectId: string | null };

export type DeploymentFiling = Pick<DeploymentSettingsDbOutput, "projectId"> & { ownerAddress: string | null };

export type NamedDeploymentFiling = Pick<DeploymentSettingsDbOutput, "projectId" | "name">;

/** One organization and, when the request is narrowed, the projects of it a location lookup may answer for. */
export type DeploymentReach = { organizationId: string; projectIds?: readonly string[] };

const ROLES_REACHING_EVERY_PROJECT: OrganizationRole[] = ["owner", "admin"];

const ROLES_REACHING_GRANTED_PROJECTS: OrganizationRole[] = ["member", "viewer"];

const NVIDIA_PROBE_SOURCE = "nvidia-smi" satisfies GpuProbeSource;

const DSEQ_LOOKUP_BATCH_SIZE = 1000;

/** The wallet a deployment's settings row is looked up for: a team wallet files its deployments under its organization, any other wallet under its user. */
export type DeploymentWallet = Pick<UserWalletOutput, "userId" | "organizationId">;

const OWNER_WALLET_ALIAS = "deployment_owner_wallet";
const TeamOrganizations = alias(Organizations, "deployment_team_organization");
const OwnerWallets = alias(UserWallets, OWNER_WALLET_ALIAS);
const ownerWalletsTable = sql`${UserWallets} as ${sql.identifier(OWNER_WALLET_ALIAS)}`;
export const UNFILED_DEPLOYMENT_ERROR_CODE = "deployment_record_unfiled";

const WRITER_ROWS_ALIAS = "deployment_writer_rows";
const WriterRows = alias(DeploymentSettings, WRITER_ROWS_ALIAS);
const writerRowsTable = sql`${DeploymentSettings} as ${sql.identifier(WRITER_ROWS_ALIAS)}`;
const isFiledInTeam = and(eq(TeamOrganizations.id, DeploymentSettings.organizationId), eq(TeamOrganizations.type, "team"));
const ownerWalletId = sql`case when ${TeamOrganizations.id} is null
  then (
    select ${OwnerWallets.id} from ${ownerWalletsTable}
    where ${OwnerWallets.userId} = ${DeploymentSettings.userId}
      and (${OwnerWallets.organizationId} is null or ${DeploymentSettings.organizationId} is null or ${OwnerWallets.organizationId} = ${DeploymentSettings.organizationId})
  )
  else (select ${OwnerWallets.id} from ${ownerWalletsTable} where ${OwnerWallets.organizationId} = ${DeploymentSettings.organizationId} and ${isOnDemandWallet(OwnerWallets)})
end`;

/** What a deployment list shows about a deployment, as distinct from the fuller row a single settings read answers with. */
export type ListedDeploymentSetting = Pick<DeploymentSettingsDbOutput, "name" | "closed" | "runtimeLimitHours" | "runtimeEndsAt">;

export type ReachableDeployment = {
  id: string;
  dseq: string;
  owner: string;
  projectId: string | null;
  setting: ListedDeploymentSetting;
};

export type ReachableDeploymentQuery = {
  organizationId: string;
  projectId?: string;
  search?: string;
};

export type UnclosedReachableDeployment = {
  id: string;
  dseq: string;
  owner: string;
  projectId: string | null;
  name: string | null;
  isRecent: boolean;
};

/** The rows a page is drawn from: the named ones, or every row flagged closed plus the named ones. */
export type ReachablePageScope = { ids: string[] } | { flaggedClosedOrIds: string[] };

export type ReachablePageQuery = ReachableDeploymentQuery & { among: ReachablePageScope; reverse: boolean; skip: number; limit: number };

/** A won auto-funding claim: the deployment setting id and the exact marker the claim wrote. */
export type FundingClaim = {
  id: string;
  claimedAt: string;
};

export type FailoverDeployment = { owner: string; dseq: string; walletId: number; organizationId: string; userId: string | null };

export type ExpiredRuntimeDeployment = {
  id: string;
  userId: FilerId;
  dseq: string;
  runtimeEndsAt: Date;
};

export type ExpiringRuntimeDeployment = {
  id: string;
  dseq: string;
  walletId: number;
  address: string;
  userId: FilerId;
  runtimeLimitHours: number;
  runtimeEndsAt: Date;
  /** The deadline as stored, in text, so a claim can match it without losing the sub-millisecond digits a `Date` drops. */
  runtimeEndsAtMarker: string;
};

export type OpenDeployment = {
  id: string;
  userId: FilerId;
  dseq: string;
  address: string;
  createdAt: Date;
};

/** A deployment's stored secrets token alongside the id it is sealed to and the timestamp every legitimate secrets write bumps. */
export type DeploymentStoredSecrets = {
  id: string;
  sealedSecrets: string;
  updatedAt: Date | null;
};

/** A user's stored secrets token with the deployment it is bound to, which re-sealing it under another key has to name. */
export type DeploymentStoredSecretsOfUser = DeploymentStoredSecrets & Pick<DeploymentSettingsDbOutput, "dseq" | "organizationId">;

/** A team deployment's stored secrets token with the member the row is filed under, null once they deleted their account. */
export type DeploymentStoredSecretsOfTeam = DeploymentStoredSecrets & Pick<DeploymentSettingsDbOutput, "dseq" | "userId"> & { organizationId: string };

export type StoredLeaseGpus = { readings: LeaseGpuReading[]; offers: LeaseGpuOffer[] };

export type LiveManagedDeployment = {
  userId: FilerId;
  dseq: string;
  walletId: number;
  address: string;
  createdAt: Date;
  hasDetectedGpus: boolean;
  hasOfferedGpus: boolean;
};

export type LiveTrialDeployment = {
  userId: string;
  dseq: string;
  walletId: number;
  createdAt: Date;
};

export type AutoTopUpDeployment = {
  id: string;
  userId: FilerId;
  walletId: number;
  /** Null for an organization's wallet, whose credit warnings are not tied to a user. */
  walletUserId: string | null;
  dseq: string;
  address: string;
  isWalletAutoTopUpEnabled: boolean;
  walletIsTrialing: boolean;
  walletCreatedAt: Date;
  walletActivatedAt: Date | null;
  walletCreditsLowNotifiedAt: Date | null;
  runtimeLimitHours: number | null;
  runtimeEndsAt: Date | null;
  lastFundedAt: Date | null;
};

/**
 * A deployment funds itself unless its owner turns that off: creating one already requires an
 * initialised managed wallet, so there is no owner for whom auto top-up cannot work.
 */
const AUTO_TOP_UP_ENABLED_BY_DEFAULT = true;

/** Writers without a request context name the organization, and the project when they know it, so the row is filed where a request would have filed it. */
export type DeploymentSettingOwner = {
  userId: string;
  dseq: string;
  organizationId?: string | null;
  projectId?: string | null;
};

export type FiledDeployment = Pick<DeploymentSettingOwner, "userId" | "dseq"> & { organizationId: string | null };

/** A team deployment whose filer deleted their account keeps its row with no user, so that row is written by its id. */
export type OrphanedDeployment = { orphanId: DeploymentSettingsOutput["id"] };

export type ProviderUnreachableClaim = (FiledDeployment | OrphanedDeployment) & { downSinceMarker: string };

@singleton()
export class DeploymentSettingRepository extends OrgScopedRepository<Table, DeploymentSettingsInput, DeploymentSettingsOutput> {
  constructor(
    @InjectPg() protected readonly pg: ApiPgDatabase,
    @InjectPgTable("DeploymentSettings") protected readonly table: Table,
    protected readonly txManager: TxService,
    protected readonly executionContextService: ExecutionContextService
  ) {
    super(pg, table, txManager, executionContextService, "DeploymentSetting", "DeploymentSettings");
  }

  protected newInstance() {
    return new DeploymentSettingRepository(this.pg, this.table, this.txManager, this.executionContextService) as this;
  }

  protected get filesIntoProjects() {
    return true;
  }

  /**
   * Applies the auto top-up default here rather than as a column default, so every row is written by
   * code that can be read and tested. The column is NOT NULL with no database default on purpose: it
   * makes `autoTopUpEnabled` required on a direct `insert(DeploymentSettings)`, so a write that skips
   * this method has to state its own value instead of silently inheriting one nobody chose.
   */
  override create(input: DeploymentSettingsInput): Promise<DeploymentSettingsOutput> {
    return super.create({ ...input, autoTopUpEnabled: input.autoTopUpEnabled ?? AUTO_TOP_UP_ENABLED_BY_DEFAULT });
  }

  async detachFromTeams(userId: string): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ userId: null })
      .where(this.unscoped("account-deletion").whereAccessibleBy(writtenForTeamBy(this.table, userId)));
  }

  /**
   * The names for one page of deployments, keyed by dseq and absent for a dseq with no row. One query for the
   * page rather than one per deployment, since a list of 100 would otherwise be 100 round trips.
   *
   * Scoped twice over like the single read, by the wallet the deployments belong to and by `accessibleBy` from
   * the caller's ability, because two owners holding the same dseq is an ordinary state: a query naming only the
   * dseqs would answer with another owner's names.
   */
  async findNamesByDseqs({ wallet, dseqs }: { wallet: DeploymentWallet; dseqs: string[] }): Promise<Map<string, string | null>> {
    if (dseqs.length === 0) {
      return new Map();
    }

    const rows = await this.cursor
      .select({ dseq: this.table.dseq, name: this.table.name })
      .from(this.table)
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), inArray(this.table.dseq, dseqs))))
      .orderBy(...this.#lastFiledFirst);

    return new Map(rows.map(row => [row.dseq, row.name]));
  }

  /**
   * What the console holds about one page of deployments, keyed by dseq and absent for a dseq with no row,
   * under the same double scoping as {@link findNamesByDseqs}. The name is read off the same row, so a list
   * joining these needs no separate name lookup.
   */
  async findListedSettings({ wallet, dseqs }: { wallet: DeploymentWallet; dseqs: string[] }): Promise<Map<string, ListedDeploymentSetting>> {
    if (dseqs.length === 0) {
      return new Map();
    }

    const rows = await this.cursor
      .select({
        dseq: this.table.dseq,
        setting: {
          name: this.table.name,
          closed: this.table.closed,
          runtimeLimitHours: this.table.runtimeLimitHours,
          runtimeEndsAt: this.table.runtimeEndsAt
        }
      })
      .from(this.table)
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), inArray(this.table.dseq, dseqs))))
      .orderBy(...this.#lastFiledFirst);

    return new Map(rows.map(({ dseq, setting }) => [dseq, setting]));
  }

  /** Where the deployment a wallet holds under this dseq is filed: the wallet's organization and the project of the oldest row there, absent for a wallet in no organization. */
  async findTenancy({ walletAddress, dseq }: { walletAddress: string; dseq: string }): Promise<DeploymentTenancy | undefined> {
    const [tenancy] = await this.cursor
      .select({ organizationId: Organizations.id, organizationType: Organizations.type, projectId: this.table.projectId })
      .from(UserWallets)
      .innerJoin(Organizations, eq(Organizations.id, UserWallets.organizationId))
      .leftJoin(this.table, and(eq(this.table.organizationId, Organizations.id), eq(this.table.dseq, dseq)))
      .where(eq(UserWallets.address, walletAddress))
      .orderBy(asc(this.table.createdAt), asc(this.table.id))
      .limit(1);

    return tenancy;
  }

  /** Keyed by dseq and absent for a dseq with no row, under the same double scoping as {@link findNamesByDseqs}; a deleted project reads as none. */
  async findProjectIdsByDseqs({ wallet, dseqs }: { wallet: DeploymentWallet; dseqs: string[] }): Promise<Map<string, string | null>> {
    if (dseqs.length === 0) {
      return new Map();
    }

    const rows = await this.cursor
      .select({ dseq: this.table.dseq, isInDeletedProject: sql<boolean>`${Projects.deletedAt} is not null`, projectId: this.table.projectId })
      .from(this.table)
      .leftJoin(Projects, eq(Projects.id, this.table.projectId))
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), inArray(this.table.dseq, dseqs))));

    return new Map(rows.map(row => [row.dseq, row.isInDeletedProject ? null : row.projectId]));
  }

  /** At most `limit` reachable rows not flagged closed, with the address owning each on chain; `isRecent` marks a row filed within `recentMinutes`. */
  async findUnclosedReachable(
    query: ReachableDeploymentQuery,
    { limit, recentMinutes }: { limit: number; recentMinutes: number }
  ): Promise<UnclosedReachableDeployment[]> {
    const rows = await this.cursor
      .select({
        id: this.table.id,
        dseq: this.table.dseq,
        owner: sql<string>`${UserWallets.address}`,
        name: this.table.name,
        isRecent: sql<boolean>`coalesce(${this.table.createdAt} > now() - make_interval(mins => ${recentMinutes}), false)`,
        projectId: this.table.projectId
      })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .leftJoin(Projects, eq(Projects.id, this.table.projectId))
      .where(this.#whereReachable(query, eq(this.table.closed, false)))
      .limit(limit);

    return rows.map(({ id, dseq, owner, projectId, name, isRecent }) => ({ id, dseq, owner, projectId, name, isRecent }));
  }

  /** One page of reachable rows in dseq order, with the address owning each on chain, and how many rows the page is drawn from. */
  async findReachablePage({ among, reverse, skip, limit, ...query }: ReachablePageQuery): Promise<{ deployments: ReachableDeployment[]; total: number }> {
    const where = this.#whereReachable(
      query,
      "ids" in among ? inArray(this.table.id, among.ids) : or(eq(this.table.closed, true), inArray(this.table.id, among.flaggedClosedOrIds))
    );
    const order = reverse ? desc : asc;
    const significantDseq = sql`ltrim(${this.table.dseq}, '0')`;
    const [rows, [{ total }]] = await Promise.all([
      this.cursor
        .select({
          id: this.table.id,
          dseq: this.table.dseq,
          owner: sql<string>`${UserWallets.address}`,
          setting: {
            name: this.table.name,
            closed: this.table.closed,
            runtimeLimitHours: this.table.runtimeLimitHours,
            runtimeEndsAt: this.table.runtimeEndsAt
          },
          projectId: this.table.projectId
        })
        .from(this.table)
        .leftJoin(TeamOrganizations, isFiledInTeam)
        .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
        .leftJoin(Projects, eq(Projects.id, this.table.projectId))
        .where(where)
        .orderBy(order(sql`length(${significantDseq})`), order(significantDseq), order(UserWallets.address), order(this.table.id))
        .limit(limit)
        .offset(skip),
      this.cursor
        .select({ total: sql<number>`count(*)::int` })
        .from(this.table)
        .leftJoin(TeamOrganizations, isFiledInTeam)
        .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
        .leftJoin(Projects, eq(Projects.id, this.table.projectId))
        .where(where)
    ]);

    return { deployments: rows.map(({ id, dseq, owner, projectId, setting }) => ({ id, dseq, owner, projectId, setting })), total };
  }

  /** Bounded to the organization it names, and leaves out rows filed in a deleted project so a deleted project lists like one that never existed. */
  #whereReachable({ organizationId, projectId, search }: ReachableDeploymentQuery, ...conditions: Array<SQL | undefined>) {
    return this.whereAccessibleBy(
      and(
        eq(this.table.organizationId, organizationId),
        isNotNull(UserWallets.address),
        isNull(Projects.deletedAt),
        projectId ? eq(this.table.projectId, projectId) : undefined,
        search ? or(ilike(this.table.name, containsPattern(search)), ilike(this.table.dseq, containsPattern(search))) : undefined,
        ...conditions
      )
    );
  }

  /** Under the same double scoping as {@link findNamesByDseqs}; the null-name condition is what lets the partial index on named rows serve it. */
  async findDseqsByNameContaining({ wallet, text }: { wallet: DeploymentWallet; text: string }): Promise<string[]> {
    const rows = await this.cursor
      .select({ dseq: this.table.dseq })
      .from(this.table)
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), isNotNull(this.table.name), ilike(this.table.name, containsPattern(text)))));

    return rows.map(row => row.dseq);
  }

  /** Reads across every organization the user belongs to unless held `within` one, which no active organization covers, preferring the user's own deployment when two share the dseq. */
  async findLocation({ userId, dseq, within }: { userId: string; dseq: string; within?: DeploymentReach }): Promise<DeploymentLocation | undefined> {
    if (within?.projectIds?.length === 0) return undefined;

    const [location] = await this.cursor
      .select({ organizationId: Organizations.id, organizationSlug: Organizations.slug, projectId: this.table.projectId })
      .from(this.table)
      .innerJoin(Organizations, and(eq(Organizations.id, this.table.organizationId), isNull(Organizations.deletedAt)))
      .innerJoin(OrganizationMembers, and(eq(OrganizationMembers.organizationId, Organizations.id), eq(OrganizationMembers.userId, userId)))
      .leftJoin(ProjectMembers, and(eq(ProjectMembers.projectId, this.table.projectId), eq(ProjectMembers.userId, userId)))
      .leftJoin(Projects, and(eq(Projects.organizationId, this.table.organizationId), eq(Projects.id, this.table.projectId)))
      .where(
        this.unscoped("deployment-location").whereAccessibleBy(
          and(
            eq(this.table.dseq, dseq),
            within && eq(this.table.organizationId, within.organizationId),
            within?.projectIds && inArray(this.table.projectId, [...within.projectIds]),
            or(
              inArray(OrganizationMembers.role, ROLES_REACHING_EVERY_PROJECT),
              and(
                inArray(OrganizationMembers.role, ROLES_REACHING_GRANTED_PROJECTS),
                isNotNull(Projects.id),
                isNull(Projects.deletedAt),
                or(isNotNull(ProjectMembers.id), eq(OrganizationMembers.projectAccess, "all"))
              )
            )
          )
        )
      )
      .orderBy(desc(eq(this.table.userId, userId)), desc(this.table.createdAt))
      .limit(1);

    return location;
  }

  /** Keyed by dseq and absent for a deployment with neither recorded, under the same double scoping as {@link findNamesByDseqs}. */
  async findLeaseGpus({ wallet, dseqs }: { wallet: DeploymentWallet; dseqs: string[] }): Promise<Map<string, StoredLeaseGpus>> {
    if (dseqs.length === 0) {
      return new Map();
    }

    const rows = await this.cursor
      .select({ dseq: this.table.dseq, detectedGpus: this.table.detectedGpus, offeredGpus: this.table.offeredGpus })
      .from(this.table)
      .where(
        this.whereAccessibleBy(
          and(this.#filedFor(wallet), inArray(this.table.dseq, dseqs), or(isNotNull(this.table.detectedGpus), isNotNull(this.table.offeredGpus)))
        )
      )
      .orderBy(...this.#lastFiledFirst);

    return new Map(rows.map(row => [row.dseq, { readings: row.detectedGpus ?? [], offers: row.offeredGpus ?? [] }]));
  }

  /** As {@link findLeaseGpus}, keyed by row id for rows that other members of the organization may have filed. */
  async findLeaseGpusByIds(ids: string[]): Promise<Map<string, StoredLeaseGpus>> {
    if (ids.length === 0) {
      return new Map();
    }

    const rows = await this.cursor
      .select({ id: this.table.id, detectedGpus: this.table.detectedGpus, offeredGpus: this.table.offeredGpus })
      .from(this.table)
      .where(this.whereAccessibleBy(and(inArray(this.table.id, ids), or(isNotNull(this.table.detectedGpus), isNotNull(this.table.offeredGpus)))));

    return new Map(rows.map(row => [row.id, { readings: row.detectedGpus ?? [], offers: row.offeredGpus ?? [] }]));
  }

  /** One entry per driver version, each reporter counted once for the version it read last, most widely reported first, with the UTC day it was last read. */
  async findRecentNvidiaDrivers({
    provider,
    since,
    limit,
    minReporters
  }: {
    provider: string;
    since: Date;
    limit: number;
    minReporters: number;
  }): Promise<RecentNvidiaDriver[]> {
    const detectedAt = sql`(reading->>'detectedAt')::timestamptz`;
    const latestReadings = this.cursor
      .selectDistinctOn([this.table.userId], {
        walletId: sql<number>`${UserWallets.id}`.as("wallet_id"),
        driverVersion: sql<string>`reading->>'driverVersion'`.as("driver_version"),
        detectedAt: sql<string>`${detectedAt}`.as("detected_at")
      })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .crossJoinLateral(sql`jsonb_array_elements(${this.table.detectedGpus}) as reading`)
      .where(
        this.unscoped("gpu-driver-statistics").whereAccessibleBy(
          and(
            sql`${this.table.detectedGpus} @> ${JSON.stringify([{ provider, source: NVIDIA_PROBE_SOURCE }])}::jsonb`,
            sql`reading->>'provider' = ${provider}`,
            sql`reading->>'source' = ${NVIDIA_PROBE_SOURCE}`,
            sql`reading->>'driverVersion' ~ ${NVIDIA_DRIVER_VERSION.source}`,
            sql`${detectedAt} >= ${since.toISOString()}::timestamptz`,
            isNotNull(this.table.userId),
            eq(UserWallets.isTrialing, false),
            isNull(UserWallets.abuseLockedAt)
          )
        )
      )
      .orderBy(this.table.userId, desc(detectedAt))
      .as("latest_driver_readings");
    const reportingWallets = sql`count(distinct ${latestReadings.walletId})`;
    const lastDetectedAt = sql`max(${latestReadings.detectedAt})`;

    return await this.cursor
      .select({
        driverVersion: latestReadings.driverVersion,
        lastSeenDate: sql<string>`to_char(${lastDetectedAt} at time zone 'UTC', 'YYYY-MM-DD')`
      })
      .from(latestReadings)
      .groupBy(latestReadings.driverVersion)
      .having(sql`${reportingWallets} >= ${minReporters}`)
      .orderBy(desc(reportingWallets), desc(lastDetectedAt))
      .limit(limit);
  }

  /** The row a deployment was first filed under, which is the one every member of an organization reads and writes; a personal wallet never answers with a row its user filed in another organization. */
  async findOneOfWallet(wallet: DeploymentWallet, dseq: string): Promise<DeploymentSettingsOutput | undefined> {
    const [row] = await this.cursor
      .select()
      .from(this.table)
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), eq(this.table.dseq, dseq))))
      .orderBy(asc(this.table.createdAt), asc(this.table.id))
      .limit(1);

    return row && this.toOutput(row);
  }

  /** Paid deployments with failover on, by the on-demand wallet that owns them on chain; one a reservation owns has no lease under that address. */
  async findWithFailoverAcrossOrganizations(): Promise<FailoverDeployment[]> {
    const rows = await this.cursor
      .select({
        owner: UserWallets.address,
        dseq: this.table.dseq,
        walletId: UserWallets.id,
        organizationId: this.table.organizationId,
        userId: sql<string | null>`coalesce(${UserWallets.userId}, ${this.table.userId})`
      })
      .from(this.table)
      .innerJoin(UserWallets, and(eq(UserWallets.organizationId, this.table.organizationId), isOnDemandWallet(UserWallets)))
      .where(
        and(
          eq(this.table.failoverEnabled, true),
          eq(this.table.closed, false),
          isNotNull(this.table.sdl),
          isNotNull(UserWallets.address),
          eq(UserWallets.isTrialing, false),
          isNull(UserWallets.abuseLockedAt)
        )
      );

    return rows.map(({ owner, ...row }) => ({ ...row, owner: owner! }));
  }

  async findFiledRowsOfWallet(wallet: DeploymentWallet, dseqs: readonly string[]): Promise<{ id: string; dseq: string }[]> {
    if (dseqs.length === 0) return [];

    return await this.cursor
      .select({ id: this.table.id, dseq: this.table.dseq })
      .from(this.table)
      .where(this.whereAccessibleBy(and(this.#filedFor(wallet), inArray(this.table.dseq, [...dseqs]))));
  }

  /** Within an organization a deployment keeps the row it was first filed under, so a key naming another member resolves to that row. */
  async findFiledKey(key: { userId: string; dseq: string }): Promise<{ key: { userId: FilerId; dseq: string }; isFiled: boolean }> {
    if (!this.scopedOrganizationId) return { key, isFiled: false };

    const [filed] = await this.cursor
      .select({ userId: this.table.userId })
      .from(this.table)
      .where(this.whereInOrganization(eq(this.table.dseq, key.dseq)))
      .orderBy(asc(this.table.createdAt), asc(this.table.id))
      .limit(1);

    return filed ? { key: { userId: filed.userId, dseq: key.dseq }, isFiled: true } : { key, isFiled: false };
  }

  /** Gives a team deployment whose filer deleted their account to the writer, and answers whose row to write to, since a concurrent writer may win or the writer may already hold a row of it. */
  async refileOrphanUnder(id: DeploymentSettingsOutput["id"], userId: string): Promise<string> {
    const [refiled] = await this.cursor
      .update(this.table)
      .set({ userId, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.id, id),
            isNull(this.table.userId),
            sql`not exists (select 1 from ${writerRowsTable} where ${WriterRows.dseq} = ${this.table.dseq} and ${WriterRows.userId} = ${userId})`
          )
        )
      )
      .returning({ id: this.table.id });

    if (refiled) return userId;

    const [current] = await this.cursor
      .select({ userId: this.table.userId, dseq: this.table.dseq, organizationId: this.table.organizationId })
      .from(this.table)
      .where(this.whereAccessibleBy(eq(this.table.id, id)));

    if (current?.userId) return current.userId;

    if (current && (await this.#holdsRowInOrganization(userId, current))) return userId;

    throw createError(409, "This deployment's record cannot be taken over while you hold a record of the same deployment id in another organization", {
      errorCode: UNFILED_DEPLOYMENT_ERROR_CODE
    });
  }

  async #holdsRowInOrganization(userId: string, deployment: { dseq: string; organizationId: string | null }): Promise<boolean> {
    const [own] = await this.cursor
      .select({ id: this.table.id })
      .from(this.table)
      .where(
        this.whereAccessibleBy(
          and(eq(this.table.dseq, deployment.dseq), eq(this.table.userId, userId), sql`${this.table.organizationId} = ${deployment.organizationId}`)
        )
      )
      .limit(1);

    return !!own;
  }

  async findOwnerWalletId(id: DeploymentSettingsOutput["id"]): Promise<number | undefined> {
    const [row] = await this.cursor
      .select({ walletId: UserWallets.id })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(this.whereAccessibleBy(eq(this.table.id, id)));

    return row?.walletId;
  }

  /** Rows of one deployment come back newest first, so the row it was first filed under is the one a map keyed by dseq keeps. */
  get #lastFiledFirst() {
    return [desc(this.table.createdAt), desc(this.table.id)];
  }

  /** An ownerless wallet matches no row rather than every row with a null column. */
  #filedFor(wallet: DeploymentWallet): SQL | undefined {
    return wallet.userId
      ? and(eq(this.table.userId, wallet.userId), this.#isFiledIn({ userId: wallet.userId, organizationId: wallet.organizationId }))
      : sql`${this.table.organizationId} = ${wallet.organizationId}`;
  }

  /** A row no organization holds yet is its filer's own; naming no organization holds the row to the filer's personal one. */
  #isFiledIn({ userId, organizationId }: { userId: string; organizationId?: string | null }): SQL | undefined {
    const personalOrganizationId = sql`(select ${Organizations.id} from ${Organizations} where ${Organizations.type} = 'personal' and ${Organizations.createdByUserId} = ${userId})`;

    return or(isNull(this.table.organizationId), eq(this.table.organizationId, organizationId ?? personalOrganizationId));
  }

  /** Merges under a row lock so a reading lands on what is stored now, and returns false when the deployment has no row to hold it. */
  async mergeGpuReadings({ wallet, dseq, readings }: { wallet: DeploymentWallet; dseq: string; readings: LeaseGpuReading[] }): Promise<boolean> {
    const ofDeployment = this.whereAccessibleBy(and(this.#filedFor(wallet), eq(this.table.dseq, dseq)));

    return await this.ensureTransaction(async tx => {
      const [row] = await tx.select({ detectedGpus: this.table.detectedGpus }).from(this.table).where(ofDeployment).for("update");

      if (!row) {
        return false;
      }

      await tx
        .update(this.table)
        .set({ detectedGpus: mergeLeaseGpuReadings(row.detectedGpus ?? [], readings), updatedAt: sql`now()` })
        .where(ofDeployment);

      return true;
    });
  }

  /** Merges under a row lock like {@link mergeGpuReadings}, and returns false when the deployment has no row to hold the offers. */
  async mergeGpuOffers({ wallet, dseq, offers }: { wallet: DeploymentWallet; dseq: string; offers: LeaseGpuOffer[] }): Promise<boolean> {
    const ofDeployment = this.whereAccessibleBy(and(this.#filedFor(wallet), eq(this.table.dseq, dseq)));

    return await this.ensureTransaction(async tx => {
      const [row] = await tx.select({ offeredGpus: this.table.offeredGpus }).from(this.table).where(ofDeployment).for("update");

      if (!row) {
        return false;
      }

      await tx
        .update(this.table)
        .set({ offeredGpus: mergeLeaseGpuOffers(row.offeredGpus ?? [], offers), updatedAt: sql`now()` })
        .where(ofDeployment);

      return true;
    });
  }

  /** Reads every owner in one query, because the per-owner lookup this used to repeat selects from the same tables under the same filters. */
  async *findAutoTopUpDeploymentsByOwnerIteratively(): AsyncGenerator<{
    address: string;
    walletId: number;
    deploymentSettings: AutoTopUpDeployment[];
  }> {
    const deploymentsByOwner = new Map<string, AutoTopUpDeployment[]>();

    for (const deployment of await this.#findAutoTopUpDeployments()) {
      deploymentsByOwner.set(deployment.address, [...(deploymentsByOwner.get(deployment.address) ?? []), deployment]);
    }

    for (const [address, deploymentSettings] of deploymentsByOwner) {
      yield { address, walletId: deploymentSettings[0].walletId, deploymentSettings };
    }
  }

  findAutoTopUpDeploymentsByOwner(address: string): Promise<AutoTopUpDeployment[]> {
    return this.#findAutoTopUpDeployments(address);
  }

  async findOpenInProject({ organizationId, projectId }: { organizationId: string; projectId: string }): Promise<OpenDeployment[]> {
    const deployments = await this.cursor
      .select({
        id: this.table.id,
        userId: this.table.userId,
        dseq: this.table.dseq,
        address: UserWallets.address,
        createdAt: this.table.createdAt
      })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(
        this.whereAccessibleBy(
          and(eq(this.table.organizationId, organizationId), eq(this.table.projectId, projectId), eq(this.table.closed, false), isNotNull(UserWallets.address))
        )
      );

    return deployments as OpenDeployment[];
  }

  /** Two rows of one organization rarely share a dseq; when they do, the older row decides, so every reader attributes the deployment alike. */
  async findProjectIdsInOrganizationByDseqs(organizationId: string, dseqs: readonly string[]): Promise<Map<string, string | null>> {
    const filings = await this.findNamedFilingsInOrganizationByDseqs(organizationId, dseqs);

    return new Map([...filings].map(([dseq, { projectId }]) => [dseq, projectId]));
  }

  /** The project and name of each dseq, the older row deciding a shared dseq like {@link findProjectIdsInOrganizationByDseqs}. */
  async findNamedFilingsInOrganizationByDseqs(organizationId: string, dseqs: readonly string[]): Promise<Map<string, NamedDeploymentFiling>> {
    const filings = new Map<string, NamedDeploymentFiling>();

    for (const batch of chunk([...new Set(dseqs)], DSEQ_LOOKUP_BATCH_SIZE)) {
      const rows = await this.cursor
        .select({ dseq: this.table.dseq, projectId: this.table.projectId, name: this.table.name })
        .from(this.table)
        .where(this.whereInOrganization(and(eq(this.table.organizationId, organizationId), inArray(this.table.dseq, batch))))
        .orderBy(asc(this.table.createdAt), asc(this.table.id));

      for (const { dseq, projectId, name } of rows) {
        if (!filings.has(dseq)) filings.set(dseq, { projectId, name });
      }
    }

    return filings;
  }

  /** Read from the older row of a shared dseq like {@link findProjectIdsInOrganizationByDseqs}, with the address of the wallet that owns the deployment on chain. */
  async findFilingInOrganization(organizationId: string, dseq: string): Promise<DeploymentFiling | undefined> {
    const [filing] = await this.cursor
      .select({ projectId: this.table.projectId, ownerAddress: UserWallets.address })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .leftJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(this.whereInOrganization(and(eq(this.table.organizationId, organizationId), eq(this.table.dseq, dseq))))
      .orderBy(asc(this.table.createdAt), asc(this.table.id))
      .limit(1);

    return filing;
  }

  async markAsClosedInProject({ organizationId, projectId }: { organizationId: string; projectId: string }, ids: string[]): Promise<void> {
    if (!ids.length) {
      return;
    }

    await this.updateWhere(
      this.whereAccessibleBy(and(eq(this.table.organizationId, organizationId), eq(this.table.projectId, projectId), inArray(this.table.id, ids))),
      { closed: true }
    );
  }

  /** Keyset-paged on `id`, the leading column of `id_auto_top_up_enabled_closed_idx`, so each batch stays an index scan. */
  async *findOpenDeploymentsIteratively({ batchSize }: { batchSize: number }): AsyncGenerator<OpenDeployment[]> {
    let cursor: string | undefined;

    while (true) {
      const batch = await this.pg
        .select({
          id: this.table.id,
          userId: this.table.userId,
          dseq: this.table.dseq,
          address: UserWallets.address,
          createdAt: this.table.createdAt
        })
        .from(this.table)
        .leftJoin(TeamOrganizations, isFiledInTeam)
        .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
        .where(this.whereAccessibleBy(and(eq(this.table.closed, false), isNotNull(UserWallets.address), ...(cursor ? [gt(this.table.id, cursor)] : []))))
        .orderBy(asc(this.table.id))
        .limit(batchSize);

      if (!batch.length) {
        return;
      }

      yield batch as OpenDeployment[];

      if (batch.length < batchSize) {
        return;
      }

      cursor = batch[batch.length - 1].id;
    }
  }

  /** Rows holding no secret are left out, so a fingerprint's row and byte counts describe the deployments that actually carry one. */
  async *findStoredSecretsIteratively({ batchSize }: { batchSize: number }): AsyncGenerator<DeploymentStoredSecrets[]> {
    assertBatchSize(batchSize);

    let cursor: string | undefined;

    while (true) {
      const batch = await this.pg
        .select({ id: this.table.id, sealedSecrets: this.table.sealedSecrets, updatedAt: this.table.updatedAt })
        .from(this.table)
        .where(this.whereAccessibleBy(and(isNotNull(this.table.sealedSecrets), ...(cursor ? [gt(this.table.id, cursor)] : []))))
        .orderBy(asc(this.table.id))
        .limit(batchSize);

      if (!batch.length) {
        return;
      }

      yield batch as DeploymentStoredSecrets[];

      if (batch.length < batchSize) {
        return;
      }

      cursor = batch[batch.length - 1].id;
    }
  }

  /** One user's deployments that hold a secret, so a re-key is bounded by that user's own rows rather than the fleet. */
  async *findStoredSecretsByUserIteratively({ userId, batchSize }: { userId: string; batchSize: number }): AsyncGenerator<DeploymentStoredSecretsOfUser[]> {
    assertBatchSize(batchSize);

    let cursor: string | undefined;

    while (true) {
      const batch = await this.pg
        .select({
          id: this.table.id,
          dseq: this.table.dseq,
          organizationId: this.table.organizationId,
          sealedSecrets: this.table.sealedSecrets,
          updatedAt: this.table.updatedAt
        })
        .from(this.table)
        .where(this.whereAccessibleBy(and(eq(this.table.userId, userId), isNotNull(this.table.sealedSecrets), ...(cursor ? [gt(this.table.id, cursor)] : []))))
        .orderBy(asc(this.table.id))
        .limit(batchSize);

      if (!batch.length) {
        return;
      }

      yield batch as DeploymentStoredSecretsOfUser[];

      if (batch.length < batchSize) {
        return;
      }

      cursor = batch[batch.length - 1].id;
    }
  }

  /** Every deployment filed in a team that still exists and holds a secret, sealed for a member or for the team, since telling the two apart needs the token's header. */
  async *findStoredSecretsOfTeamsIteratively({ batchSize }: { batchSize: number }): AsyncGenerator<DeploymentStoredSecretsOfTeam[]> {
    assertBatchSize(batchSize);

    let cursor: string | undefined;

    while (true) {
      const batch = await this.pg
        .select({
          id: this.table.id,
          dseq: this.table.dseq,
          userId: this.table.userId,
          organizationId: this.table.organizationId,
          sealedSecrets: this.table.sealedSecrets,
          updatedAt: this.table.updatedAt
        })
        .from(this.table)
        .innerJoin(Organizations, and(eq(Organizations.id, this.table.organizationId), eq(Organizations.type, "team"), isNull(Organizations.deletedAt)))
        .where(this.whereAccessibleBy(and(isNotNull(this.table.sealedSecrets), ...(cursor ? [gt(this.table.id, cursor)] : []))))
        .orderBy(asc(this.table.id))
        .limit(batchSize);

      if (!batch.length) {
        return;
      }

      yield batch as DeploymentStoredSecretsOfTeam[];

      if (batch.length < batchSize) {
        return;
      }

      cursor = batch[batch.length - 1].id;
    }
  }

  /** Guards on the token as it was read, so a value the user replaced in between is left as the user wrote it; the timestamp moves because this is a legitimate secrets write. */
  async resealIfUnchanged(id: string, sealedSecrets: string, resealed: string | null): Promise<boolean> {
    const [row] = await this.cursor
      .update(this.table)
      .set({ sealedSecrets: resealed, updatedAt: sql`now()` })
      .where(this.whereAccessibleBy(and(eq(this.table.id, id), eq(this.table.sealedSecrets, sealedSecrets))))
      .returning({ id: this.table.id });

    return row !== undefined;
  }

  async #findAutoTopUpDeployments(address?: string): Promise<AutoTopUpDeployment[]> {
    const clauses = [eq(this.table.autoTopUpEnabled, true), eq(this.table.closed, false), isNotNull(UserWallets.address)];

    if (address !== undefined) {
      clauses.push(eq(UserWallets.address, address));
    }

    const deployments = await this.pg
      .select({
        id: this.table.id,
        userId: this.table.userId,
        dseq: this.table.dseq,
        walletId: UserWallets.id,
        walletUserId: UserWallets.userId,
        address: UserWallets.address,
        isWalletAutoTopUpEnabled: sql<boolean>`coalesce(${WalletSetting.autoReloadEnabled} and ${WalletSetting.autoReloadPausedAt} is null, false)`,
        walletIsTrialing: sql<boolean>`coalesce(${UserWallets.isTrialing}, true)`,
        walletCreatedAt: UserWallets.createdAt,
        walletActivatedAt: UserWallets.activatedAt,
        walletCreditsLowNotifiedAt: UserWallets.creditsLowNotifiedAt,
        runtimeLimitHours: this.table.runtimeLimitHours,
        runtimeEndsAt: this.table.runtimeEndsAt,
        lastFundedAt: this.table.lastFundedAt
      })
      .from(this.table)
      .leftJoin(Users, eq(this.table.userId, Users.id))
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .leftJoin(WalletSetting, eq(UserWallets.id, WalletSetting.walletId))
      .where(this.whereAccessibleBy(and(...clauses)))
      .orderBy(desc(this.table.id));

    return deployments as AutoTopUpDeployment[];
  }

  /** `closed` is Console bookkeeping that drifts from the chain, so these are candidates the probe job re-checks on chain. */
  async findLiveTrialDeployments({ maxAgeHours }: { maxAgeHours: number }): Promise<LiveTrialDeployment[]> {
    const hours = Math.max(1, Math.trunc(maxAgeHours));
    const deployments = await this.cursor
      .select({
        userId: this.table.userId,
        dseq: this.table.dseq,
        walletId: UserWallets.id,
        createdAt: this.table.createdAt
      })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.closed, false),
            eq(UserWallets.isTrialing, true),
            isNotNull(UserWallets.address),
            isNull(UserWallets.abuseLockedAt),
            gt(this.table.createdAt, sql`now() - make_interval(hours => ${sql.raw(String(hours))})`)
          )
        )
      )
      .orderBy(desc(this.table.createdAt));

    return deployments as LiveTrialDeployment[];
  }

  /** Every managed deployment the console still believes is open, trialing or not, as candidates a job re-checks on chain. */
  async findLiveManagedDeployments({ maxAgeHours }: { maxAgeHours: number }): Promise<LiveManagedDeployment[]> {
    const hours = Math.max(1, Math.trunc(maxAgeHours));
    const deployments = await this.cursor
      .select({
        userId: this.table.userId,
        dseq: this.table.dseq,
        walletId: UserWallets.id,
        address: UserWallets.address,
        createdAt: this.table.createdAt,
        hasDetectedGpus: sql<boolean>`${this.table.detectedGpus} is not null`,
        hasOfferedGpus: sql<boolean>`${this.table.offeredGpus} is not null`
      })
      .from(this.table)
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.closed, false),
            isNotNull(UserWallets.address),
            isNull(UserWallets.abuseLockedAt),
            gt(this.table.createdAt, sql`now() - make_interval(hours => ${sql.raw(String(hours))})`)
          )
        )
      )
      .orderBy(desc(this.table.createdAt));

    return deployments as LiveManagedDeployment[];
  }

  /**
   * Deployments whose runtime limit has run out and that have not been marked closed yet. Deliberately
   * ignores `autoTopUpEnabled`: a user who turned funding off after setting a limit still asked for the
   * deployment to end at the deadline, and closing it is what honours that.
   *
   * Feeds the hourly reconcile that backstops the per-deployment close jobs, so it selects only what a
   * job payload needs. The owner wallet is resolved when the job runs rather than joined here, which
   * also keeps a row whose wallet is missing visible instead of silently dropping it from the sweep.
   */
  async findExpiredRuntimeDeployments(): Promise<ExpiredRuntimeDeployment[]> {
    const deployments = await this.pg
      .select({
        id: this.table.id,
        userId: this.table.userId,
        dseq: this.table.dseq,
        runtimeEndsAt: this.table.runtimeEndsAt
      })
      .from(this.table)
      .where(this.whereAccessibleBy(and(eq(this.table.closed, false), isNotNull(this.table.runtimeEndsAt), lt(this.table.runtimeEndsAt, sql`now()`))))
      .orderBy(desc(this.table.id));

    return deployments as ExpiredRuntimeDeployment[];
  }

  /**
   * Deployments approaching their runtime limit that have not been warned about this deadline yet.
   *
   * `minLimitHours` keeps short-lived deployments out: a user who asked for two hours does not need an
   * email about a deadline they set minutes earlier and can barely act on. Rows already past their
   * deadline are left to `findExpiredRuntimeDeployments`, and trial wallets are excluded because a trial
   * deployment already gets its own `beforeCloseTrialDeployment` warning.
   *
   * Eligibility is keyed on the deadline itself rather than a plain "already notified" flag, so raising
   * a limit re-arms the warning for the new deadline with no extra bookkeeping in `applyRuntimeLimit`,
   * and dropping a limit takes the row out of the sweep by nulling `runtimeEndsAt`.
   */
  async findExpiringRuntimeDeployments({ leadHours, minLimitHours }: { leadHours: number; minLimitHours: number }): Promise<ExpiringRuntimeDeployment[]> {
    const deployments = await this.pg
      .select({
        id: this.table.id,
        dseq: this.table.dseq,
        userId: this.table.userId,
        walletId: UserWallets.id,
        address: UserWallets.address,
        runtimeLimitHours: this.table.runtimeLimitHours,
        runtimeEndsAt: this.table.runtimeEndsAt,
        runtimeEndsAtMarker: sql<string>`${this.table.runtimeEndsAt}::text`
      })
      .from(this.table)
      .leftJoin(Users, eq(this.table.userId, Users.id))
      .leftJoin(TeamOrganizations, isFiledInTeam)
      .innerJoin(UserWallets, eq(UserWallets.id, ownerWalletId))
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.closed, false),
            eq(UserWallets.isTrialing, false),
            gte(this.table.runtimeLimitHours, minLimitHours),
            isNotNull(this.table.runtimeEndsAt),
            gt(this.table.runtimeEndsAt, sql`now()`),
            lte(this.table.runtimeEndsAt, sql`now() + (${leadHours} * interval '1 hour')`),
            sql`${this.table.runtimeEndingNotifiedFor} is distinct from ${this.table.runtimeEndsAt}`
          )
        )
      )
      .orderBy(desc(this.table.id));

    return deployments as ExpiringRuntimeDeployment[];
  }

  /**
   * Claims the right to warn about one deployment's deadline, returning false when another pass already
   * has it. Matching on the deadline keeps the claim tied to the one it was taken for, so an extension
   * landing mid-sweep cannot be marked as warned by a pass that read the old deadline.
   *
   * The marker is matched as text, like `releaseFundingClaim` does: deadlines anchored from `now()` carry
   * microseconds, and a `Date` drops them, so comparing the round-tripped value would reject every
   * deadline the countdown itself set.
   *
   * Callers claim before sending rather than stamping after. The sweep runs far more often than the
   * warning window is wide, so a send that succeeded but failed to stamp would repeat the same email on
   * every pass until the deadline. A send that fails gives the claim back through
   * `releaseRuntimeEndingClaim`, so the warning is retried rather than lost.
   */
  async claimRuntimeEndingNotification(id: string, runtimeEndsAtMarker: string): Promise<boolean> {
    const [claimed] = await this.cursor
      .update(this.table)
      .set({ runtimeEndingNotifiedFor: sql`${this.table.runtimeEndsAt}`, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.id, id),
            eq(this.table.runtimeEndsAt, sql`${runtimeEndsAtMarker}::timestamptz`),
            sql`${this.table.runtimeEndingNotifiedFor} is distinct from ${this.table.runtimeEndsAt}`
          )
        )
      )
      .returning({ id: this.table.id });

    return !!claimed;
  }

  /**
   * Gives back a claim whose notification was never accepted, so the next sweep can warn about the same
   * deadline. Scoped to the exact deadline the claim was taken against, so a release arriving after an
   * extension cannot clear the stamp a later pass wrote for the new deadline.
   */
  async releaseRuntimeEndingClaim(id: string, runtimeEndsAtMarker: string): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ runtimeEndingNotifiedFor: null, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.id, id),
            eq(this.table.runtimeEndsAt, sql`${runtimeEndsAtMarker}::timestamptz`),
            eq(this.table.runtimeEndingNotifiedFor, sql`${runtimeEndsAtMarker}::timestamptz`)
          )
        )
      );
  }

  /**
   * Records what a deployment is, at the moment it is created and again every time it is updated: the
   * SDL it was given, stripped of its secrets and small enough to keep, the manifest version it commits
   * on chain, and the runtime limit its creator chose. One statement, so a deployment can never end up
   * remembering half of itself, and so the sealed secrets a later phase adds land in the same write as
   * the SDL they belong to.
   *
   * Upserts on the (dseq, userId) unique because a settings read creates a row lazily, because the
   * caller retries a create that failed to broadcast, and because an update of a deployment that
   * predates any record has to produce the row a create would have. The conflict branch leaves every
   * field it does not name as the earlier writer set them, and an absent runtime limit or name counts
   * as unnamed: drizzle drops undefined out of the set clause, so neither creating nor updating
   * without one can clear what is already there.
   *
   * `sealedSecrets` reads that same rule in both directions, which is why it is typed to allow null.
   * A create always states a value — the token, or null when the request carried no secrets — so a
   * retry replaces whatever a failed attempt left behind rather than inheriting it. An update states
   * nothing, so a token it was never given survives it.
   */
  async upsertDefinition({
    userId,
    dseq,
    sdl,
    manifestVersion,
    runtimeLimitHours,
    sealedSecrets,
    name,
    projectId,
    templateId,
    templateVersionId
  }: {
    userId: string;
    dseq: string;
    sdl: string;
    manifestVersion: string;
    runtimeLimitHours?: number;
    sealedSecrets?: string | null;
    name?: string;
    projectId?: string;
    templateId?: string;
    templateVersionId?: string;
  }): Promise<string> {
    const values = await this.attributeToRequiredOrganization({
      userId,
      dseq,
      autoTopUpEnabled: AUTO_TOP_UP_ENABLED_BY_DEFAULT,
      sdl,
      manifestVersion,
      runtimeLimitHours,
      sealedSecrets,
      name,
      projectId,
      templateId,
      templateVersionId
    });
    const upsert = (cursor: ApiPgDatabase | ApiTransaction) =>
      cursor
        .insert(this.table)
        .values(values)
        .onConflictDoUpdate({
          target: [this.table.dseq, this.table.userId],
          set: { sdl, manifestVersion, runtimeLimitHours, sealedSecrets, name, templateId, templateVersionId, updatedAt: sql`now()` },
          setWhere: this.whereAccessibleBy(this.#isFiledIn(values))
        });
    const [row] = this.ability ? await this.writeChecked(cursor => upsert(cursor).returning()) : await upsert(this.cursor).returning({ id: this.table.id });

    return this.requireWrittenRow(row).id;
  }

  /** Written before every create is sent, so the compensation proves the deployment absent from the last moment a create could have been sent rather than from when the record was written. */
  async recordCreateAttempt(id: DeploymentSettingsOutput["id"]): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ updatedAt: sql`now()` })
      .where(eq(this.table.id, id));
  }

  /** The expected version is compared inside this statement's own WHERE, not by a prior read, so two patches racing over one document cannot both write. */
  async replaceDefinitionIfVersionMatches({
    userId,
    dseq,
    sdl,
    manifestVersion,
    sealedSecrets,
    name,
    expectedManifestVersion
  }: {
    userId: string;
    dseq: string;
    sdl: string;
    manifestVersion: string;
    sealedSecrets: string | null;
    name?: string;
    expectedManifestVersion?: string;
  }): Promise<{ id: string; name: string | null } | undefined> {
    const [row] = await this.cursor
      .update(this.table)
      .set({ sdl, manifestVersion, sealedSecrets, name, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.userId, userId),
            eq(this.table.dseq, dseq),
            isNotNull(this.table.sdl),
            ...this.#versionGuard(expectedManifestVersion, manifestVersion)
          )
        )
      )
      .returning({ id: this.table.id, name: this.table.name });

    return row;
  }

  /** Guarded in its own conflict clause, so a definition another request recorded first is never replaced, and a row created without one keeps every other choice its writer made. */
  async recordDefinitionIfAbsent({
    userId,
    dseq,
    sdl,
    manifestVersion,
    sealedSecrets,
    closed
  }: {
    userId: string;
    dseq: string;
    sdl: string;
    manifestVersion: string;
    sealedSecrets: string | null;
    closed: boolean;
  }): Promise<string | undefined> {
    const values = await this.attributeToRequiredOrganization({
      userId,
      dseq,
      autoTopUpEnabled: closed ? false : AUTO_TOP_UP_ENABLED_BY_DEFAULT,
      closed,
      sdl,
      manifestVersion,
      sealedSecrets
    });
    this.ability?.throwUnlessCanExecute(values);

    const [row] = await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({
        target: [this.table.dseq, this.table.userId],
        set: { sdl, manifestVersion, sealedSecrets, updatedAt: sql`now()` },
        setWhere: this.whereAccessibleBy(and(isNull(this.table.sdl), this.#isFiledIn(values)))
      })
      .returning({ id: this.table.id });

    return row?.id;
  }

  /** A row already carrying the version this write computes is that write's own output, so a guarded retry succeeds rather than conflicting: `manifestVersion` hashes the resolved manifest, and equal versions mean equal effective state down to the secret values. */
  #versionGuard(expectedManifestVersion: string | undefined, manifestVersion: string) {
    if (expectedManifestVersion === undefined) return [];

    return [or(eq(this.table.manifestVersion, expectedManifestVersion), eq(this.table.manifestVersion, manifestVersion))];
  }

  /** Conflicts are ignored rather than merged, so a row another path already wrote keeps every choice its writer made. */
  /**
   * Names a deployment whether or not the console already holds a row for it, because a rename is the one write
   * that reaches deployments predating the definition recording — exactly the ones whose names still live only in
   * a browser. Keyed on (dseq, userId) with the caller's own id, so it can only ever write the caller's own row.
   */
  async upsertName({ userId, dseq, name }: { userId: string; dseq: string; name: string }): Promise<string | null> {
    const values = await this.attributeToRequiredOrganization({ userId, dseq, autoTopUpEnabled: AUTO_TOP_UP_ENABLED_BY_DEFAULT, name });
    const upsert = (cursor: ApiPgDatabase | ApiTransaction) =>
      cursor
        .insert(this.table)
        .values(values)
        .onConflictDoUpdate({
          target: [this.table.dseq, this.table.userId],
          set: { name, updatedAt: sql`now()` },
          setWhere: this.whereAccessibleBy(this.#isFiledIn(values))
        });
    const [row] = this.ability ? await this.writeChecked(cursor => upsert(cursor).returning()) : await upsert(this.cursor).returning({ name: this.table.name });

    return this.requireWrittenRow(row).name;
  }

  async createDefaultIfMissing({ userId, dseq, organizationId, projectId }: DeploymentSettingOwner): Promise<boolean> {
    const rows = await this.cursor
      .insert(this.table)
      .values(await this.attributeToRequiredOrganization({ userId, dseq, organizationId, projectId, autoTopUpEnabled: AUTO_TOP_UP_ENABLED_BY_DEFAULT }))
      .onConflictDoNothing({ target: [this.table.dseq, this.table.userId] })
      .returning({ id: this.table.id });

    return rows.length > 0;
  }

  /**
   * Raises a deployment's runtime limit and shifts an anchored deadline by the same delta in one
   * guarded UPDATE. The WHERE clause re-checks every rule the service validated, plus the caller's
   * ability predicate, so two extensions racing each other cannot compound past one increment and a
   * row the caller cannot update stays untouched; and because callers pass an absolute total rather
   * than a delta, a retried request is a no-op instead of a second extension. Returns undefined when
   * the row no longer satisfies the rules.
   *
   * `greatest(runtime_ends_at, now())` extends from the present when the deadline has already passed,
   * so an extension always buys the full increment. A null deadline stays null: anchoring belongs to
   * lease start. A limit set through the API on a deployment whose lease is already running therefore
   * stays unanchored until the draining sweep's late-anchor fallback picks it up within the hour. The
   * web UI never hits that path, since it sets the limit before any lease exists.
   *
   * Turns auto top-up on with the limit, because funding is what keeps the deployment alive up to the
   * deadline. A limited row with funding off is never anchored and never funded, so its limit would
   * report a runtime the deployment never gets.
   */
  async applyRuntimeLimit({
    userId,
    dseq,
    runtimeLimitHours,
    maxIncrementHours
  }: {
    userId: string;
    dseq: string;
    runtimeLimitHours: number;
    maxIncrementHours: number;
  }): Promise<DeploymentSettingsOutput | undefined> {
    const [row] = await this.cursor
      .update(this.table)
      .set({
        runtimeLimitHours,
        autoTopUpEnabled: true,
        runtimeEndsAt: sql`case
          when ${this.table.runtimeEndsAt} is null then null
          else greatest(${this.table.runtimeEndsAt}, now()) + ((${runtimeLimitHours} - ${this.table.runtimeLimitHours}) * interval '1 hour')
        end`,
        updatedAt: sql`now()`
      })
      .where(
        this.whereAccessibleBy(
          and(
            eq(this.table.userId, userId),
            eq(this.table.dseq, dseq),
            eq(this.table.closed, false),
            or(
              isNull(this.table.runtimeLimitHours),
              and(lt(this.table.runtimeLimitHours, runtimeLimitHours), gte(this.table.runtimeLimitHours, runtimeLimitHours - maxIncrementHours))
            )
          )
        )
      )
      .returning();

    if (!row) return undefined;

    return this.toOutput(row);
  }

  /**
   * Anchors a runtime-limited deployment's absolute deadline at now + its limit, keeping an already
   * anchored deadline via coalesce so concurrent funding passes and job retries agree on one clock.
   * Returns the row's deadline, or null when the deployment has no runtime limit.
   */
  async startRuntimeCountdown(id: string): Promise<Date | null> {
    const [row] = await this.cursor
      .update(this.table)
      .set({
        runtimeEndsAt: sql`coalesce(${this.table.runtimeEndsAt}, now() + (${this.table.runtimeLimitHours} * interval '1 hour'))`,
        updatedAt: sql`now()`
      })
      .where(this.whereAccessibleBy(and(eq(this.table.id, id), isNotNull(this.table.runtimeLimitHours))))
      .returning({ runtimeEndsAt: this.table.runtimeEndsAt });

    return row?.runtimeEndsAt ?? null;
  }

  async markAsClosed(ids: string[]): Promise<void> {
    if (!ids.length) {
      return;
    }

    await this.updateManyById(ids, { closed: true });
  }

  /**
   * Atomically claims deployments for auto-funding, returning only the claims this caller won.
   * A deployment is claimable when it has never been funded or its last funding is older than
   * the cooldown. Concurrent callers (hourly cron, immediate job, a retry) racing for the same
   * id resolve to a single winner via the row-lock re-check, so each is funded at most once per
   * cooldown. Ids are sorted so overlapping batches lock rows in the same order. The claim marker
   * comes back as text to keep full microsecond precision, which `releaseFundingClaim` matches on.
   */
  async claimForFunding(ids: string[], cooldownMinutes: number): Promise<FundingClaim[]> {
    if (!ids.length) {
      return [];
    }

    const orderedIds = [...ids].sort();

    const claimed = await this.cursor
      .update(this.table)
      .set({ lastFundedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(
          and(
            inArray(this.table.id, orderedIds),
            or(isNull(this.table.lastFundedAt), lt(this.table.lastFundedAt, sql`now() - (${cooldownMinutes} * interval '1 minute')`))
          )
        )
      )
      .returning({ id: this.table.id, claimedAt: sql<string>`${this.table.lastFundedAt}::text` });

    return claimed;
  }

  /**
   * Releases a funding claim so the next pass can retry, used when the deposit did not land. Each
   * release is scoped to the exact marker its claim wrote, so a caller whose claim already aged out
   * of the cooldown and was re-taken by another pass cannot clear that newer claim.
   */
  async releaseFundingClaim(claims: FundingClaim[]): Promise<void> {
    if (!claims.length) {
      return;
    }

    await this.cursor
      .update(this.table)
      .set({ lastFundedAt: null, updatedAt: sql`now()` })
      .where(
        this.whereAccessibleBy(or(...claims.map(claim => and(eq(this.table.id, claim.id), eq(this.table.lastFundedAt, sql`${claim.claimedAt}::timestamp`)))))
      );
  }

  /** Claimed before the email goes out, not stamped after, because the sweep runs many times an hour while an outage lasts days. */
  async claimProviderUnreachableNotification(claim: ProviderUnreachableClaim): Promise<boolean> {
    if ("orphanId" in claim) return await this.#claimProviderUnreachableNotificationOfOrphan(claim);

    const { userId, dseq, organizationId, downSinceMarker } = claim;
    const values = await this.attributeToRequiredOrganization({
      userId,
      dseq,
      organizationId,
      autoTopUpEnabled: false,
      providerUnreachableNotifiedFor: sql`${downSinceMarker}::timestamptz`
    });
    const [claimed] = await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({
        target: [this.table.dseq, this.table.userId],
        set: { providerUnreachableNotifiedFor: sql`${downSinceMarker}::timestamptz`, updatedAt: sql`now()` },
        setWhere: this.whereAccessibleBy(and(this.#isNotNotifiedFor(downSinceMarker), this.#isFiledIn(values)))
      })
      .returning({ id: this.table.id });

    return !!claimed;
  }

  async #claimProviderUnreachableNotificationOfOrphan({ orphanId, downSinceMarker }: OrphanedDeployment & { downSinceMarker: string }): Promise<boolean> {
    const [claimed] = await this.cursor
      .update(this.table)
      .set({ providerUnreachableNotifiedFor: sql`${downSinceMarker}::timestamptz`, updatedAt: sql`now()` })
      .where(this.whereAccessibleBy(and(eq(this.table.id, orphanId), this.#isNotNotifiedFor(downSinceMarker))))
      .returning({ id: this.table.id });

    return !!claimed;
  }

  #isNotNotifiedFor(downSinceMarker: string): SQL {
    return sql`${this.table.providerUnreachableNotifiedFor} is distinct from ${downSinceMarker}::timestamptz`;
  }

  /** Scoped to the exact outage the claim was taken against, so a late release cannot clear the stamp a later pass wrote for a newer outage. */
  async releaseProviderUnreachableClaim(claim: ProviderUnreachableClaim): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ providerUnreachableNotifiedFor: null, updatedAt: sql`now()` })
      .where(this.whereAccessibleBy(and(this.#rowOf(claim), eq(this.table.providerUnreachableNotifiedFor, sql`${claim.downSinceMarker}::timestamptz`))));
  }

  #rowOf(deployment: FiledDeployment | OrphanedDeployment): SQL | undefined {
    if ("orphanId" in deployment) return eq(this.table.id, deployment.orphanId);

    return and(eq(this.table.userId, deployment.userId), eq(this.table.dseq, deployment.dseq), this.#isFiledIn(deployment));
  }

  /**
   * Records that a deployment is closed, creating the row when the deployment has none — a deployment
   * created before settings existed, or outside the web app, still has to be remembered as closed or
   * every later sweep would try to close it again. Such a row is written with funding off, since a
   * closed deployment has nothing to fund.
   */
  /** Leaves open a row the user filed in another organization than the close is filed in, since a dseq can be shared across tenants. */
  async markClosed(close: (DeploymentSettingOwner | OrphanedDeployment) & Pick<DeploymentSettingsInput, "consoleCloseReason">): Promise<void> {
    if ("orphanId" in close) return await this.#markOrphanClosed(close);

    const { userId, dseq, organizationId, consoleCloseReason } = close;
    const values = await this.attributeToRequiredOrganization({ userId, dseq, organizationId, autoTopUpEnabled: false, closed: true, consoleCloseReason });

    await this.cursor
      .insert(this.table)
      .values(values)
      .onConflictDoUpdate({
        target: [this.table.dseq, this.table.userId],
        set: { closed: true, consoleCloseReason: sql`coalesce(${this.table.consoleCloseReason}, excluded.console_close_reason)`, updatedAt: sql`now()` },
        setWhere: this.whereAccessibleBy(this.#isFiledIn(values))
      });
  }

  async #markOrphanClosed({ orphanId, consoleCloseReason }: OrphanedDeployment & Pick<DeploymentSettingsInput, "consoleCloseReason">): Promise<void> {
    await this.cursor
      .update(this.table)
      .set({ closed: true, consoleCloseReason: sql`coalesce(${this.table.consoleCloseReason}, ${consoleCloseReason ?? null})`, updatedAt: sql`now()` })
      .where(this.whereAccessibleBy(eq(this.table.id, orphanId)));
  }
}
