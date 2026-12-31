import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { jsonbBigint } from "@src/lib/jsonb-bigint/jsonb-bigint.column";
import type { StoredProviderVerification } from "@src/types/provider-verification";

export const providerInventory = pgTable(
  "provider_inventory",
  {
    owner: text("owner").primaryKey(),
    hostUri: text("host_uri").notNull(),
    isOnline: boolean("is_online").notNull().default(false),
    isOnlineSince: timestamp("is_online_since", { withTimezone: true }),

    inventory: jsonbBigint("inventory").notNull().default({}),

    totalAvailableCpu: bigint("total_available_cpu", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalAvailableMemory: bigint("total_available_memory", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalAvailableGpu: bigint("total_available_gpu", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalAvailableEph: bigint("total_available_eph", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalAvailablePersistent: bigint("total_available_persistent", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    totalAvailableLeasedIp: bigint("total_available_leased_ip", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    maxNodeFreeCpu: bigint("max_node_free_cpu", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    maxNodeFreeMemory: bigint("max_node_free_memory", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    maxNodeFreeGpu: bigint("max_node_free_gpu", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    reclamationWindow: integer("reclamation_window"),

    gpuModels: text("gpu_models").array().notNull().default([]),
    storageClasses: text("storage_classes").array().notNull().default([]),

    selfAttributes: jsonbBigint("self_attributes").notNull().default([]),
    signedAttributes: jsonbBigint("signed_attributes").notNull().default([]),
    auditedBy: text("audited_by").array().notNull().default([]),
    verification: jsonbBigint("verification").$type<StoredProviderVerification>(),

    akashVersion: text("akash_version"),
    cosmosSdkVersion: text("cosmos_sdk_version"),
    versionsCheckedAt: timestamp("versions_checked_at", { withTimezone: true }),

    ip: text("ip"),
    ipRegion: text("ip_region"),
    ipRegionCode: text("ip_region_code"),
    ipCountry: text("ip_country"),
    ipCountryCode: text("ip_country_code"),
    ipLat: numeric("ip_lat"),
    ipLon: numeric("ip_lon"),
    locationCheckedAt: timestamp("location_checked_at", { withTimezone: true }),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  table => ({
    onlineIdx: index("idx_provider_inventory_online")
      .on(table.owner)
      .where(sql`is_online AND is_online_since IS NOT NULL`)
  })
);
