import { randomUUID } from "node:crypto";
import type postgres from "postgres";

export interface LegacySnapshotSeed {
  owner: string;
  checkDate: Date;
  isOnline?: boolean;
  isLastSuccessOfDay?: boolean;
  leaseCount?: number | null;
  deploymentCount?: number | null;
  activeCPU?: bigint | null;
  activeGPU?: bigint | null;
  activeMemory?: bigint | null;
  activeEphemeralStorage?: bigint | null;
  activePersistentStorage?: bigint | null;
  pendingCPU?: bigint | null;
  pendingGPU?: bigint | null;
  pendingMemory?: bigint | null;
  pendingEphemeralStorage?: bigint | null;
  pendingPersistentStorage?: bigint | null;
  availableCPU?: bigint | null;
  availableGPU?: bigint | null;
  availableMemory?: bigint | null;
  availableEphemeralStorage?: bigint | null;
  availablePersistentStorage?: bigint | null;
  nodes?: LegacyNodeSeed[];
}

export interface LegacyNodeSeed {
  gpuAllocatable: bigint;
  gpuAllocated: bigint;
  gpus?: Array<{ vendor: string | null; name: string | null }>;
}

const RESOURCE_COLUMNS = [
  "activeCPU",
  "activeGPU",
  "activeMemory",
  "activeEphemeralStorage",
  "activePersistentStorage",
  "pendingCPU",
  "pendingGPU",
  "pendingMemory",
  "pendingEphemeralStorage",
  "pendingPersistentStorage",
  "availableCPU",
  "availableGPU",
  "availableMemory",
  "availableEphemeralStorage",
  "availablePersistentStorage"
] as const;

/** The legacy indexer's provider snapshot tables, reduced to the columns and indexes the history import reads. */
export async function createLegacyProviderSnapshotTables(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS "provider" (
      "owner" varchar(255) PRIMARY KEY,
      "hostUri" varchar(255) NOT NULL,
      "createdHeight" integer NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS "providerSnapshot" (
      "id" uuid PRIMARY KEY,
      "owner" varchar(255) NOT NULL,
      "isLastOfDay" boolean NOT NULL DEFAULT false,
      "isLastSuccessOfDay" boolean NOT NULL DEFAULT false,
      "isOnline" boolean NOT NULL,
      "checkDate" timestamp with time zone NOT NULL,
      "error" text,
      "deploymentCount" integer,
      "leaseCount" integer,
      ${RESOURCE_COLUMNS.map(column => `"${column}" bigint`).join(",\n")}
    );
    CREATE INDEX IF NOT EXISTS "provider_snapshot_checkdate_where_islastsuccessofday" ON "providerSnapshot" ("checkDate") WHERE "isLastSuccessOfDay" = true;
    CREATE TABLE IF NOT EXISTS "providerSnapshotNode" (
      "id" uuid PRIMARY KEY,
      "snapshotId" uuid NOT NULL,
      "name" varchar(255),
      "gpuAllocatable" bigint,
      "gpuAllocated" bigint
    );
    CREATE INDEX IF NOT EXISTS "provider_snapshot_node_snapshot_id" ON "providerSnapshotNode" ("snapshotId");
    CREATE TABLE IF NOT EXISTS "providerSnapshotNodeGPU" (
      "id" uuid PRIMARY KEY,
      "snapshotNodeId" uuid NOT NULL,
      "vendor" varchar(255),
      "name" varchar(255),
      "modelId" varchar(255),
      "interface" varchar(255),
      "memorySize" varchar(255)
    );
    CREATE INDEX IF NOT EXISTS "provider_snapshot_node_g_p_u_snapshot_node_id" ON "providerSnapshotNodeGPU" ("snapshotNodeId");
    TRUNCATE "provider", "providerSnapshot", "providerSnapshotNode", "providerSnapshotNodeGPU";
  `);
}

export async function seedLegacyProvider(sql: postgres.Sql, input: { owner: string; hostUri?: string }): Promise<void> {
  await sql`INSERT INTO "provider" ("owner", "hostUri") VALUES (${input.owner}, ${input.hostUri ?? `https://${input.owner}:8443`})`;
}

export async function seedLegacySnapshot(sql: postgres.Sql, input: LegacySnapshotSeed): Promise<string> {
  const id = randomUUID();
  const resources = Object.fromEntries(RESOURCE_COLUMNS.map(column => [column, input[column]?.toString() ?? null]));

  await sql`
    INSERT INTO "providerSnapshot" ${sql({
      id,
      owner: input.owner,
      isOnline: input.isOnline ?? true,
      isLastSuccessOfDay: input.isLastSuccessOfDay ?? true,
      checkDate: input.checkDate.toISOString(),
      leaseCount: input.leaseCount ?? null,
      deploymentCount: input.deploymentCount ?? null,
      ...resources
    })}
  `;

  for (const node of input.nodes ?? []) {
    const nodeId = randomUUID();
    await sql`
      INSERT INTO "providerSnapshotNode" ("id", "snapshotId", "name", "gpuAllocatable", "gpuAllocated")
      VALUES (${nodeId}, ${id}, 'node', ${String(node.gpuAllocatable)}, ${String(node.gpuAllocated)})
    `;
    for (const gpu of node.gpus ?? []) {
      await sql`INSERT INTO "providerSnapshotNodeGPU" ("id", "snapshotNodeId", "vendor", "name") VALUES (${randomUUID()}, ${nodeId}, ${gpu.vendor}, ${gpu.name})`;
    }
  }

  return id;
}
