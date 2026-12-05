import { Day } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendRollupService } from "./trial-credit-spend-rollup.service";

import { createAkashAddress, createAkashBlock, createDeployment, createDeploymentGroup, createLease, createProvider } from "@test/seeders";
import { seedUserWithWallet } from "@test/seeders/db/user-with-wallet.seeder";

const BLOCKS_IN_SEEDED_DAY = 101;
const BLOCKS_BEFORE_TRIAL_END = 40;

describe(TrialCreditSpendRollupService.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  it("stores what wallets paid on a completed day while on their trial and leaves out everything else", async () => {
    const { service, repository, network } = setup();
    const day = await seedCompletedDay("2090-01-02");
    await createAkashBlock({ height: day.firstBlockHeight + BLOCKS_BEFORE_TRIAL_END, datetime: new Date("2090-01-02T15:00:00.000Z") });
    const [trialing, endedThatDay, endedBefore, paying] = await Promise.all([
      seedUserWithWallet({ isTrialing: true }),
      seedUserWithWallet({ isTrialing: false, trialEndedAt: new Date("2090-01-02T15:00:00.000Z") }),
      seedUserWithWallet({ isTrialing: false, trialEndedAt: new Date("2090-01-01T15:00:00.000Z") }),
      seedUserWithWallet({ isTrialing: false })
    ]);
    await seedLeaseOpenThrough(day, { owner: trialing.address, price: 3 });
    await seedLeaseOpenThrough(day, { owner: endedThatDay.address, price: 5 });
    await seedLeaseOpenThrough(day, { owner: endedBefore.address, price: 700 });
    await seedLeaseOpenThrough(day, { owner: paying.address, price: 900 });
    await seedLeaseOpenThrough(day, { owner: createAkashAddress(), price: 1100 });

    await service.rollUp();

    expect(await repository.findAllOf(network)).toContainEqual({ date: "2090-01-02", uusdSpent: BLOCKS_IN_SEEDED_DAY * 3 + BLOCKS_BEFORE_TRIAL_END * 5 });
  });

  function setup() {
    return {
      service: container.resolve(TrialCreditSpendRollupService),
      repository: container.resolve(TrialCreditSpendDayRepository),
      network: container.resolve(CoreConfigService).get("NETWORK")
    };
  }
});

async function seedCompletedDay(date: string) {
  const id = faker.string.uuid();
  const firstBlockHeight = faker.number.int({ min: 100_000_000, max: 2_000_000_000 });
  const lastBlockHeight = firstBlockHeight + BLOCKS_IN_SEEDED_DAY - 1;

  await createAkashBlock({ height: lastBlockHeight, dayId: id, isProcessed: true });
  await Day.create({
    id,
    date: new Date(`${date}T00:00:00.000Z`),
    aktPrice: 1,
    firstBlockHeight,
    lastBlockHeight,
    lastBlockHeightYet: lastBlockHeight,
    aktPriceChanged: false
  });

  return { firstBlockHeight, lastBlockHeight };
}

async function seedLeaseOpenThrough(day: { firstBlockHeight: number; lastBlockHeight: number }, input: { owner: string; price: number }) {
  const [deployment, provider] = await Promise.all([createDeployment({ owner: input.owner, dseq: faker.string.numeric(10) }), createProvider()]);
  const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: deployment.owner, dseq: deployment.dseq, gseq: 1 });

  await createLease({
    deploymentId: deployment.id,
    deploymentGroupId: group.id,
    owner: deployment.owner,
    dseq: deployment.dseq,
    gseq: 1,
    oseq: 1,
    providerAddress: provider.owner,
    createdHeight: day.firstBlockHeight - 50,
    predictedClosedHeight: (day.lastBlockHeight + 5000).toString(),
    price: input.price,
    denom: "uact"
  });
}
