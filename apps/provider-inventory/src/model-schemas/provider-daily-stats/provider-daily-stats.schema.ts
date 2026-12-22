import { sql } from "drizzle-orm";
import { bigint, date, doublePrecision, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

const resourceAmount = (name: string) =>
  bigint(name, { mode: "bigint" })
    .notNull()
    .default(sql`0`);

export const providerDailyStats = pgTable(
  "provider_daily_stats",
  {
    date: date("date", { mode: "string" }).notNull(),
    owner: text("owner").notNull(),
    hostUri: text("host_uri").notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),

    activeCpu: resourceAmount("active_cpu"),
    activeGpu: resourceAmount("active_gpu"),
    activeMemory: resourceAmount("active_memory"),
    activeEphemeralStorage: resourceAmount("active_ephemeral_storage"),
    activePersistentStorage: resourceAmount("active_persistent_storage"),

    pendingCpu: resourceAmount("pending_cpu"),
    pendingGpu: resourceAmount("pending_gpu"),
    pendingMemory: resourceAmount("pending_memory"),
    pendingEphemeralStorage: resourceAmount("pending_ephemeral_storage"),
    pendingPersistentStorage: resourceAmount("pending_persistent_storage"),

    availableCpu: resourceAmount("available_cpu"),
    availableGpu: resourceAmount("available_gpu"),
    availableMemory: resourceAmount("available_memory"),
    availableEphemeralStorage: resourceAmount("available_ephemeral_storage"),
    availablePersistentStorage: resourceAmount("available_persistent_storage"),

    leaseCount: integer("lease_count").notNull().default(0),
    deploymentCount: integer("deployment_count").notNull().default(0),
    nodeCount: integer("node_count").notNull().default(0),
    gpuNodeCount: integer("gpu_node_count").notNull().default(0)
  },
  table => ({
    pk: primaryKey({ columns: [table.date, table.owner] })
  })
);

export const providerGpuDailyStats = pgTable(
  "provider_gpu_daily_stats",
  {
    date: date("date", { mode: "string" }).notNull(),
    owner: text("owner").notNull(),
    vendor: text("vendor").notNull(),
    model: text("model").notNull(),
    nodeCount: integer("node_count").notNull().default(0),
    totalGpus: integer("total_gpus").notNull().default(0),
    /** A node's allocated GPUs are shared out over its GPU entries, so a node mixing models leases a fraction of a GPU per model. */
    leasedGpus: doublePrecision("leased_gpus").notNull().default(0)
  },
  table => ({
    pk: primaryKey({ columns: [table.date, table.owner, table.vendor, table.model] })
  })
);
