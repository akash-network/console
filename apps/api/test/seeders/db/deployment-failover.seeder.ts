import { container } from "tsyringe";

import type { ApiPgDatabase, ApiPgTables } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { createDeploymentFailover } from "../deployment-failover.seeder";
import { createDseq } from "./deployment-setting.seeder";

type DeploymentFailoverInsert = ApiPgTables["DeploymentFailovers"]["$inferInsert"];

export async function seedDeploymentFailover(
  overrides: Partial<DeploymentFailoverInsert> & Pick<DeploymentFailoverInsert, "walletId" | "organizationId" | "owner">
) {
  const { id: _id, ...defaults } = createDeploymentFailover({ userId: null, dseq: createDseq() });
  const [failover] = await container
    .resolve<ApiPgDatabase>(POSTGRES_DB)
    .insert(resolveTable("DeploymentFailovers"))
    .values({ ...defaults, ...overrides })
    .returning();

  return failover;
}
