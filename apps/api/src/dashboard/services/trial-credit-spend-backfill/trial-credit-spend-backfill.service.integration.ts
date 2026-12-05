import { DepositAuthorization } from "@akashnetwork/chain-sdk/private-types/akash.v1";
import { MsgGrant } from "@akashnetwork/chain-sdk/private-types/cosmos.v1beta1";
import { Day } from "@akashnetwork/database/dbSchemas/base";
import { faker } from "@faker-js/faker";
import { beforeAll, describe, expect, it } from "bun:test";
import { addDays } from "date-fns";
import { container } from "tsyringe";

import { CHAIN_DB } from "@src/chain";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { TrialCreditSpendDayRepository } from "@src/dashboard/repositories/trial-credit-spend-day/trial-credit-spend-day.repository";
import { TrialCreditSpendBackfillService } from "./trial-credit-spend-backfill.service";

import {
  createAkashAddress,
  createAkashBlock,
  createAkashMessage,
  createDeployment,
  createDeploymentGroup,
  createLease,
  createProvider,
  createTransaction
} from "@test/seeders";
import { createAddressReferenceInDatabase } from "@test/seeders/address-reference.seeder";

const BLOCKS_IN_SEEDED_DAY = 101;
const BLOCKS_BEFORE_PAID_GRANT = 40;
const BLOCKS_BEFORE_TOP_UP = 25;
const TRIAL_GRANT_DAYS = 30;
const PAID_GRANT_DAYS = 3650;

describe(TrialCreditSpendBackfillService.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  it("stores what the wallets the granters put on a trial paid on a past day while on it and leaves out everything else", async () => {
    const { service, repository, network } = setup();
    const day = await seedCompletedDay("2091-01-02");
    const [granter, laterGranter] = [createAkashAddress(), createAkashAddress()];
    const [trialing, convertedThatDay, convertedBefore, grantedByAnother, selfCustody] = Array.from({ length: 5 }, () => createAkashAddress());
    const [trialingOnLaterGranter, reissuedThatDay, toppedUpThatDay] = Array.from({ length: 3 }, () => createAkashAddress());
    await seedGrant({ granter, grantee: trialing, height: day.firstBlockHeight - 900, expiresInDays: TRIAL_GRANT_DAYS, isFirstOfGranter: true });
    await seedGrant({
      granter: laterGranter,
      grantee: trialingOnLaterGranter,
      height: day.firstBlockHeight - 500,
      expiresInDays: TRIAL_GRANT_DAYS,
      isFirstOfGranter: true
    });
    await seedGrant({ granter, grantee: reissuedThatDay, height: day.firstBlockHeight - 400, expiresInDays: TRIAL_GRANT_DAYS, limit: "10000000" });
    await seedGrant({ granter, grantee: reissuedThatDay, height: day.firstBlockHeight + 10, expiresInDays: PAID_GRANT_DAYS, limit: "10000000" });
    await seedGrant({ granter, grantee: toppedUpThatDay, height: day.firstBlockHeight - 300, expiresInDays: TRIAL_GRANT_DAYS, limit: "100000000" });
    await createDeployment({ owner: toppedUpThatDay, dseq: faker.string.numeric(10), createdHeight: day.firstBlockHeight - 200 });
    await seedGrant({
      granter,
      grantee: toppedUpThatDay,
      height: day.firstBlockHeight + BLOCKS_BEFORE_TOP_UP,
      expiresInDays: PAID_GRANT_DAYS,
      limit: "100000000"
    });
    await seedGrant({ granter, grantee: convertedThatDay, height: day.firstBlockHeight - 850, expiresInDays: TRIAL_GRANT_DAYS });
    await seedGrant({ granter, grantee: convertedThatDay, height: day.firstBlockHeight + BLOCKS_BEFORE_PAID_GRANT, expiresInDays: PAID_GRANT_DAYS });
    await seedGrant({ granter, grantee: convertedBefore, height: day.firstBlockHeight - 800, expiresInDays: TRIAL_GRANT_DAYS });
    await seedGrant({ granter, grantee: convertedBefore, height: day.firstBlockHeight - 700, expiresInDays: PAID_GRANT_DAYS });
    await seedGrant({ granter: createAkashAddress(), grantee: grantedByAnother, height: day.firstBlockHeight - 600, expiresInDays: TRIAL_GRANT_DAYS });
    await seedLeaseOpenThrough(day, { owner: trialing, price: 3 });
    await seedLeaseOpenThrough(day, { owner: convertedThatDay, price: 5 });
    await seedLeaseOpenThrough(day, { owner: convertedBefore, price: 700 });
    await seedLeaseOpenThrough(day, { owner: grantedByAnother, price: 900 });
    await seedLeaseOpenThrough(day, { owner: selfCustody, price: 1100 });
    await seedLeaseOpenThrough(day, { owner: trialingOnLaterGranter, price: 13 });
    await seedLeaseOpenThrough(day, { owner: reissuedThatDay, price: 17 });
    await seedLeaseOpenThrough(day, { owner: toppedUpThatDay, price: 19 });
    const date = new Date("2091-01-02T00:00:00.000Z");

    const result = await service.backfill({ granters: [granter, laterGranter], from: date, to: date });

    expect(result).toEqual({ dayCount: 1 });
    expect(await repository.findAllOf(network)).toContainEqual({
      date: "2091-01-02",
      uusdSpent: BLOCKS_IN_SEEDED_DAY * (3 + 13 + 17) + BLOCKS_BEFORE_PAID_GRANT * 5 + BLOCKS_BEFORE_TOP_UP * 19
    });
  });

  function setup() {
    return {
      service: container.resolve(TrialCreditSpendBackfillService),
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

async function seedGrant(input: { granter: string; grantee: string; height: number; expiresInDays: number; limit?: string; isFirstOfGranter?: boolean }) {
  const grantedAt = new Date("2090-12-20T12:00:00.000Z");
  const authorization = input.limit
    ? {
        typeUrl: `/${DepositAuthorization.$type}`,
        value: DepositAuthorization.encode(DepositAuthorization.fromPartial({ spendLimits: [{ denom: "uact", amount: input.limit }] })).finish()
      }
    : undefined;
  const data = MsgGrant.encode({
    granter: input.granter,
    grantee: input.grantee,
    grant: { authorization, expiration: addDays(grantedAt, input.expiresInDays) }
  }).finish();

  await createAkashBlock({ height: input.height, datetime: grantedAt });
  const transaction = await createTransaction({ height: input.height, hasProcessingError: false });
  const message = await createAkashMessage({ txId: transaction.id, height: input.height, type: `/${MsgGrant.$type}`, data: Buffer.from(data) });

  if (input.isFirstOfGranter) {
    await createAddressReferenceInDatabase({ address: input.granter, height: input.height, transactionId: transaction.id, messageId: message.id });
  }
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
