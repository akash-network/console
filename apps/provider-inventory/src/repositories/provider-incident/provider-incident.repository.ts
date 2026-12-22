import { and, asc, eq, getTableName, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import type { IncidentHistory } from "@src/domain/provider-uptime/provider-uptime";
import { providerIncidents } from "@src/model-schemas/provider-incident/provider-incident.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { type Database, PG_CLIENT } from "@src/providers/postgres.provider";
import { DbDriver } from "../db-driver/db-driver";

const INCIDENTS_TABLE = getTableName(providerIncidents);

export interface RecentIncidentRow {
  provider: string;
  startedAt: string;
  endedAt: string | null;
}

export interface OpenIncident {
  startedAt: Date;
  lastAttemptAt: Date;
}

export interface ProviderOutageRow {
  provider: string;
  hostUri: string;
  startedAt: Date;
  lastAttemptAt: Date;
}

export interface DailyDowntimeRow {
  provider: string;
  date: string; // local calendar date, "YYYY-MM-DD"
  hasOpenIncident: boolean; // true if the provider has ANY currently-open incident
  incidentCount: number; // incident intervals overlapping that day
  downtimeSeconds: number; // clipped-to-day downtime in seconds (max 86400/day)
}

export interface ProviderIncidentHistory extends IncidentHistory {
  owner: string;
}

@singleton()
export class ProviderIncidentRepository {
  readonly driver: DbDriver;
  readonly #sql: Database;

  constructor(driver: DbDriver, @inject(PG_CLIENT) sql: Database) {
    this.driver = driver;
    this.#sql = sql;
  }

  async findDailyDowntimeByProviders(providers: string[], timeZone = "UTC"): Promise<DailyDowntimeRow[]> {
    if (providers.length === 0) return [];

    const daysAgo = 7; // 7-day rolling window (today + 6 prior days)
    const sql = this.#sql;
    return sql<DailyDowntimeRow[]>`
      WITH day_bounds AS MATERIALIZED (
        SELECT
          (date_trunc('day', now() AT TIME ZONE ${timeZone}::text) - make_interval(days => g.idx))::date AS day,
          (date_trunc('day', now() AT TIME ZONE ${timeZone}::text) - make_interval(days => g.idx)) AT TIME ZONE ${timeZone}::text AS day_start,
          (date_trunc('day', now() AT TIME ZONE ${timeZone}::text) - make_interval(days => g.idx) + interval '1 day') AT TIME ZONE ${timeZone}::text AS day_end
        FROM generate_series(0, ${daysAgo - 1}) AS g(idx)
      ),
      recent AS (
        SELECT
          ${sql(providerIncidents.provider.name)} AS provider,
          ${sql(providerIncidents.startedAt.name)} AS started_at,
          ${sql(providerIncidents.endedAt.name)} IS NULL AS is_open,
          COALESCE(${sql(providerIncidents.endedAt.name)}, now()) AS ended_at
        FROM ${sql(INCIDENTS_TABLE)}
        WHERE ${sql(providerIncidents.provider.name)} IN ${sql(providers)}
          AND (${sql(providerIncidents.endedAt.name)} IS NULL
               OR ${sql(providerIncidents.endedAt.name)} >= (date_trunc('day', now() AT TIME ZONE ${timeZone}::text) - make_interval(days => 6)) AT TIME ZONE ${timeZone}::text)
      )
      SELECT
        i.provider,
        to_char(d.day, 'YYYY-MM-DD') AS "date",
        bool_or(bool_or(i.is_open)) OVER (PARTITION BY i.provider) AS "hasOpenIncident",
        count(*)::int AS "incidentCount",
        SUM(EXTRACT(EPOCH FROM (
          LEAST(i.ended_at, d.day_end) - GREATEST(i.started_at, d.day_start)
        )))::int AS "downtimeSeconds"
      FROM recent i
      JOIN day_bounds d
        ON i.started_at < d.day_end
       AND i.ended_at  > d.day_start
      GROUP BY i.provider, d.day
      ORDER BY i.provider, d.day
    `;
  }

  /** Re-dialling an open incident bumps lastAttemptAt, which is how consumers tell a live outage from one abandoned by a stalled service. */
  async openIncident(provider: string): Promise<void> {
    await this.driver
      .getDb()
      .insert(providerIncidents)
      .values({ provider })
      .onConflictDoUpdate({
        target: providerIncidents.provider,
        targetWhere: isNull(providerIncidents.endedAt),
        set: { lastAttemptAt: sql`now()` }
      });
  }

  async closeIncident(provider: string | string[]): Promise<void> {
    if (Array.isArray(provider) && provider.length === 0) return;

    const where = Array.isArray(provider) ? inArray(providerIncidents.provider, provider) : eq(providerIncidents.provider, provider);

    await this.driver
      .getDb()
      .update(providerIncidents)
      .set({ endedAt: sql`now()` })
      .where(and(where, isNull(providerIncidents.endedAt)));
  }

  async getOpenIncidents(providers: string[]): Promise<Map<string, OpenIncident>> {
    if (providers.length === 0) return new Map();

    const rows = await this.driver
      .getDb()
      .select({
        provider: providerIncidents.provider,
        startedAt: providerIncidents.startedAt,
        lastAttemptAt: providerIncidents.lastAttemptAt
      })
      .from(providerIncidents)
      .where(and(inArray(providerIncidents.provider, providers), isNull(providerIncidents.endedAt)));

    const result = new Map<string, OpenIncident>();
    for (const row of rows) {
      result.set(row.provider, { startedAt: row.startedAt, lastAttemptAt: row.lastAttemptAt });
    }
    return result;
  }

  async findOutagesStartedBefore(minAgeDays: number): Promise<ProviderOutageRow[]> {
    return await this.driver
      .getDb()
      .select({
        provider: providerIncidents.provider,
        hostUri: providerInventory.hostUri,
        startedAt: providerIncidents.startedAt,
        lastAttemptAt: providerIncidents.lastAttemptAt
      })
      .from(providerIncidents)
      .innerJoin(providerInventory, eq(providerInventory.owner, providerIncidents.provider))
      .where(and(isNull(providerIncidents.endedAt), lte(providerIncidents.startedAt, sql`now() - make_interval(days => ${minAgeDays})`)))
      .orderBy(providerIncidents.startedAt);
  }

  /** One row per tracked provider, carrying only the incidents that overlap `[since, until)`; a provider with none gets an empty list. */
  async findIncidentHistories(input: { since: Date; until: Date; owner?: string }): Promise<ProviderIncidentHistory[]> {
    const rows = await this.driver
      .getDb()
      .select({
        owner: providerInventory.owner,
        trackedSince: providerInventory.createdAt,
        startedAt: providerIncidents.startedAt,
        endedAt: providerIncidents.endedAt
      })
      .from(providerInventory)
      .leftJoin(
        providerIncidents,
        and(
          eq(providerIncidents.provider, providerInventory.owner),
          lt(providerIncidents.startedAt, input.until),
          or(isNull(providerIncidents.endedAt), gt(providerIncidents.endedAt, input.since))
        )
      )
      .where(input.owner === undefined ? undefined : eq(providerInventory.owner, input.owner))
      .orderBy(asc(providerInventory.owner), asc(providerIncidents.startedAt));

    const historyByOwner = new Map<string, ProviderIncidentHistory>();
    for (const row of rows) {
      const history = historyByOwner.get(row.owner) ?? { owner: row.owner, trackedSince: row.trackedSince, incidents: [] };
      historyByOwner.set(row.owner, history);
      if (row.startedAt) {
        history.incidents.push({ startedAt: row.startedAt, endedAt: row.endedAt });
      }
    }

    return [...historyByOwner.values()];
  }

  async deleteEndedBefore(retentionDays: number): Promise<number> {
    const deleted = await this.driver
      .getDb()
      .delete(providerIncidents)
      .where(and(isNotNull(providerIncidents.endedAt), lt(providerIncidents.endedAt, sql`now() - make_interval(days => ${retentionDays})`)));

    return deleted.count;
  }
}
