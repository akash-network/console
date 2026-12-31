import { faker } from "@faker-js/faker";

import type { DeploymentFailover, DeploymentFailoverMove } from "@src/types/deployment-failover";
import { genWalletAddress } from "./wallet";

export function buildDeploymentFailover(overrides: Partial<DeploymentFailover> = {}): DeploymentFailover {
  return { isEnabled: false, eligibility: "eligible", storesData: false, domains: [], ...overrides };
}

export function buildDeploymentFailoverMove(overrides: Partial<DeploymentFailoverMove> = {}): DeploymentFailoverMove {
  return {
    id: faker.string.uuid(),
    gseq: 1,
    reason: "lease_lost",
    status: "moving",
    outcome: null,
    fromProvider: genWalletAddress(),
    toProvider: null,
    startedAt: "2027-01-15T12:00:00.000Z",
    finishedAt: null,
    domains: [],
    ...overrides
  };
}
