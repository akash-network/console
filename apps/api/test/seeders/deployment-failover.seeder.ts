import { faker } from "@faker-js/faker";

import type { DeploymentFailoverOutput } from "@src/failover/repositories/deployment-failover/deployment-failover.repository";
import { createAkashAddress } from "./akash-address.seeder";

export function createDeploymentFailover(overrides: Partial<DeploymentFailoverOutput> = {}): DeploymentFailoverOutput {
  return {
    id: faker.string.uuid(),
    walletId: faker.number.int({ min: 1, max: 100_000 }),
    organizationId: faker.string.uuid(),
    userId: faker.string.uuid(),
    owner: createAkashAddress(),
    dseq: faker.string.numeric({ length: 8, allowLeadingZeros: false }),
    gseq: 1,
    reason: "lease_lost",
    status: "moving",
    outcome: null,
    fromProvider: createAkashAddress(),
    fromOseq: 1,
    fromPrice: { denom: "uact", amount: "10" },
    toProvider: null,
    toOseq: null,
    toPrice: null,
    chosenAt: null,
    bidsRequestedAt: null,
    excludedProviders: [],
    dnsChanges: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    finishedAt: null,
    ...overrides
  };
}
