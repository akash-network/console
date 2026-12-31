import "@src/providers";

import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { providerIncidents } from "@src/model-schemas/provider-incident/provider-incident.schema";
import { providerInventory } from "@src/model-schemas/provider-inventory/provider-inventory.schema";
import { DRIZZLE_DB } from "@src/providers/drizzle.provider";
import type { ClusterState } from "@src/types/inventory";
import { ProviderStateRepository } from "./provider-state.repository";

const STREAMED: ClusterState = { leaseCount: 1, nodes: [] };

describe(ProviderStateRepository.name, () => {
  describe("findProviderStates", () => {
    it("returns every tracked provider ordered by owner with its versions, location and cluster", async () => {
      const { repository, db } = setup();
      await seed(db, {
        owner: "akash1b",
        hostUri: "https://b:8443",
        inventory: { leaseCount: 4 },
        columns: {
          akashVersion: "0.6.4",
          cosmosSdkVersion: "0.45.16",
          ip: "203.0.113.10",
          ipRegion: "Ontario",
          ipRegionCode: "ON",
          ipCountry: "Canada",
          ipCountryCode: "CA",
          ipLat: "43.6532",
          ipLon: "-79.3832"
        }
      });
      await seed(db, { owner: "akash1a", isOnline: false, isOnlineSince: null });

      const rows = await repository.findProviderStates();

      expect(rows.map(row => row.owner)).toEqual(["akash1a", "akash1b"]);
      expect(rows[1]).toMatchObject({
        owner: "akash1b",
        hostUri: "https://b:8443",
        isOnline: true,
        akashVersion: "0.6.4",
        cosmosSdkVersion: "0.45.16",
        ip: "203.0.113.10",
        ipRegion: "Ontario",
        ipRegionCode: "ON",
        ipCountry: "Canada",
        ipCountryCode: "CA",
        ipLat: "43.6532",
        ipLon: "-79.3832",
        cluster: { leaseCount: 4 }
      });
      expect(rows[1].isOnlineSince).toBeInstanceOf(Date);
    });

    it("returns only the requested owners", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1a" });
      await seed(db, { owner: "akash1b" });
      await seed(db, { owner: "akash1c" });

      const rows = await repository.findProviderStates({ owners: ["akash1c", "akash1a", "akash1unknown"] });

      expect(rows.map(row => row.owner)).toEqual(["akash1a", "akash1c"]);
    });

    it("keeps a quantity beyond 2^53 as a bigint", async () => {
      const { repository, db } = setup();
      const huge = 10n ** 30n;
      await seed(db, { owner: "akash1huge", inventory: { reservations: { active: reserved(huge), pending: reserved(0n) } } });

      const [row] = await repository.findProviderStates();

      expect(row.cluster.reservations?.active.memory).toBe(huge);
    });

    it("answers the query time as last seen for a provider with a fresh stream", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1online" });
      const before = await dbNow(db);

      const [row] = await repository.findProviderStates();

      expect(row.lastSeenAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    });

    it("answers the start of the open outage as last seen for an offline provider that streamed before", async () => {
      const { repository, db } = setup();
      const startedAt = new Date("2026-12-01T10:00:00.000Z");
      await seed(db, { owner: "akash1down", isOnline: false, isOnlineSince: null, inventory: STREAMED });
      await db.insert(providerIncidents).values({ provider: "akash1down", startedAt });

      const [row] = await repository.findProviderStates();

      expect(row.lastSeenAt).toEqual(startedAt);
    });

    it("ignores ended outages when telling when an offline provider was last seen", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1down", isOnline: false, isOnlineSince: null, inventory: STREAMED });
      await db.insert(providerIncidents).values({
        provider: "akash1down",
        startedAt: new Date("2026-11-01T00:00:00.000Z"),
        endedAt: new Date("2026-11-02T00:00:00.000Z")
      });

      const [row] = await repository.findProviderStates();

      expect(row.lastSeenAt).toBeNull();
    });

    it("answers no last seen for a provider that never streamed", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1never", isOnline: false, isOnlineSince: null });
      await db.insert(providerIncidents).values({ provider: "akash1never", startedAt: new Date("2026-12-01T10:00:00.000Z") });

      const [row] = await repository.findProviderStates();

      expect(row.lastSeenAt).toBeNull();
    });

    it("answers no last seen for an online provider whose stream has not reconnected since a restart", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1stale", isOnline: true, isOnlineSince: null, inventory: STREAMED });

      const [row] = await repository.findProviderStates();

      expect(row).toMatchObject({ isOnline: true, isOnlineSince: null, lastSeenAt: null });
    });
  });

  describe("findCurrentClustersByHost", () => {
    it("returns only online providers whose stream delivered since the last restart", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1fresh", inventory: STREAMED });
      await seed(db, { owner: "akash1stale", isOnline: true, isOnlineSince: null });
      await seed(db, { owner: "akash1offline", isOnline: false, isOnlineSince: null });

      const rows = await repository.findCurrentClustersByHost();

      expect(rows).toEqual([{ owner: "akash1fresh", hostUri: "https://akash1fresh:8443", cluster: STREAMED }]);
    });

    it("keeps the most recently stored provider among those sharing a host", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1old", hostUri: "https://shared:8443", columns: { createdAt: new Date("2026-01-01T00:00:00.000Z") } });
      await seed(db, { owner: "akash1new", hostUri: "https://shared:8443", columns: { createdAt: new Date("2026-06-01T00:00:00.000Z") } });
      await seed(db, { owner: "akash1alone", hostUri: "https://alone:8443" });

      const rows = await repository.findCurrentClustersByHost();

      expect(rows.map(row => row.owner)).toEqual(["akash1alone", "akash1new"]);
    });

    it("keeps the first owner by address among providers sharing a host stored at the same time", async () => {
      const { repository, db } = setup();
      const createdAt = new Date("2026-01-01T00:00:00.000Z");
      await seed(db, { owner: "akash1z", hostUri: "https://shared:8443", columns: { createdAt } });
      await seed(db, { owner: "akash1y", hostUri: "https://shared:8443", columns: { createdAt } });

      const rows = await repository.findCurrentClustersByHost();

      expect(rows.map(row => row.owner)).toEqual(["akash1y"]);
    });

    it("returns only providers audited by one of the given auditors", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1first", auditedBy: ["akash1auditor1"] });
      await seed(db, { owner: "akash1second", auditedBy: ["akash1other", "akash1auditor2"] });
      await seed(db, { owner: "akash1unaudited" });

      const rows = await repository.findCurrentClustersByHost({ auditedByAnyOf: ["akash1auditor1", "akash1auditor2"] });

      expect(rows.map(row => row.owner)).toEqual(["akash1first", "akash1second"]);
    });
  });

  describe("findCurrentClustersByHost with a grace period", () => {
    it("includes a provider with a fresh stream", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1fresh", inventory: STREAMED });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows.map(row => row.owner)).toEqual(["akash1fresh"]);
    });

    it("includes an offline provider whose open outage started within the grace period, with its stored cluster", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1recent", outageStartedMinutesAgo: 60, inventory: STREAMED });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows).toEqual([{ owner: "akash1recent", hostUri: "https://akash1recent:8443", cluster: STREAMED }]);
    });

    it("excludes an offline provider whose open outage started before the grace period", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1old", outageStartedMinutesAgo: 240, updatedMinutesAgo: 1 });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows).toEqual([]);
    });

    it("excludes an offline provider within the grace period when no grace is asked for", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1recent", outageStartedMinutesAgo: 60 });

      const rows = await repository.findCurrentClustersByHost();

      expect(rows).toEqual([]);
    });

    it("includes an offline provider marked offline within the grace period before its outage opened", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1retrying", updatedMinutesAgo: 5 });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows.map(row => row.owner)).toEqual(["akash1retrying"]);
    });

    it("excludes an offline provider marked offline before the grace period with no open outage", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1long", updatedMinutesAgo: 240 });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows).toEqual([]);
    });

    it("excludes an offline provider that never streamed", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1never", outageStartedMinutesAgo: 1, inventory: {} });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows).toEqual([]);
    });

    it("includes an online provider waiting for its stream to come back when its last stream write is within the grace period", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1waiting", isOnlineSince: null, inventory: STREAMED, columns: { updatedAt: minutesAgo(30) } });

      const withGrace = await repository.findCurrentClustersByHost({ graceMinutes: 180 });
      const withoutGrace = await repository.findCurrentClustersByHost();

      expect(withGrace.map(row => row.owner)).toEqual(["akash1waiting"]);
      expect(withoutGrace).toEqual([]);
    });

    it("excludes an online provider waiting for its stream to come back when its last stream write is older than the grace period", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1waiting", isOnlineSince: null, inventory: STREAMED, columns: { updatedAt: minutesAgo(240) } });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows).toEqual([]);
    });

    it("prefers a provider with a fresh stream over one within the grace period on the same host", async () => {
      const { repository, db } = setup();
      await seed(db, { owner: "akash1fresh", hostUri: "https://shared:8443", columns: { createdAt: new Date("2026-01-01T00:00:00.000Z") } });
      await seedOffline(db, {
        owner: "akash1recent",
        hostUri: "https://shared:8443",
        outageStartedMinutesAgo: 10,
        columns: { createdAt: new Date("2026-06-01T00:00:00.000Z") }
      });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180 });

      expect(rows.map(row => row.owner)).toEqual(["akash1fresh"]);
    });

    it("applies the auditor filter to providers within the grace period", async () => {
      const { repository, db } = setup();
      await seedOffline(db, { owner: "akash1audited", outageStartedMinutesAgo: 10, columns: { auditedBy: ["akash1auditor"] } });
      await seedOffline(db, { owner: "akash1unaudited", outageStartedMinutesAgo: 10 });

      const rows = await repository.findCurrentClustersByHost({ graceMinutes: 180, auditedByAnyOf: ["akash1auditor"] });

      expect(rows.map(row => row.owner)).toEqual(["akash1audited"]);
    });
  });

  function setup() {
    const repository = container.resolve(ProviderStateRepository);
    const db = container.resolve<PostgresJsDatabase>(DRIZZLE_DB);
    return { repository, db };
  }
});

interface SeedInput {
  owner: string;
  hostUri?: string;
  isOnline?: boolean;
  isOnlineSince?: Date | null;
  auditedBy?: string[];
  inventory?: ClusterState;
  columns?: Partial<typeof providerInventory.$inferInsert>;
}

async function seed(db: PostgresJsDatabase, input: SeedInput): Promise<void> {
  await db.insert(providerInventory).values({
    owner: input.owner,
    hostUri: input.hostUri ?? `https://${input.owner}:8443`,
    isOnline: input.isOnline ?? true,
    isOnlineSince: input.isOnlineSince === undefined ? new Date() : input.isOnlineSince,
    auditedBy: input.auditedBy ?? [],
    inventory: input.inventory ?? {},
    ...input.columns
  });
}

async function seedOffline(
  db: PostgresJsDatabase,
  input: {
    owner: string;
    hostUri?: string;
    outageStartedMinutesAgo?: number;
    updatedMinutesAgo?: number;
    inventory?: ClusterState;
    columns?: SeedInput["columns"];
  }
): Promise<void> {
  await seed(db, {
    owner: input.owner,
    hostUri: input.hostUri,
    isOnline: false,
    isOnlineSince: null,
    inventory: input.inventory ?? STREAMED,
    columns: { updatedAt: minutesAgo(input.updatedMinutesAgo ?? 300), ...input.columns }
  });

  if (input.outageStartedMinutesAgo !== undefined) {
    await db.insert(providerIncidents).values({ provider: input.owner, startedAt: minutesAgo(input.outageStartedMinutesAgo) });
  }
}

function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60_000);
}

async function dbNow(db: PostgresJsDatabase): Promise<Date> {
  const [{ now }] = await db.execute<{ now: string }>(sql`SELECT now()::text AS now`);
  return new Date(now);
}

function reserved(memory: bigint) {
  return { cpuMillicores: 0n, memory, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n };
}
