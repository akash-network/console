import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { Accounts, Blocks, Delegations, StakeChanges, Transactions, Validators } from "@src/db/schema";
import { operatorToAccountAddress } from "@src/genesis/genesis-address";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import { ValidatorStakeService } from "@src/services/validator-stake/validator-stake.service";

const ALPHA = "akashvaloper1dq9wvqemmpvanmwsdttajsn4hmtx5zk7cgw7cz";
const BETA = "akashvaloper1qvsus5qg8yhre7k2c78xkkw4nvqqgev7zw5wzs";
const UNKNOWN = "akashvaloper14kn0kk33szpwus9nh8n87fjel8djx0y0uzn073";
const BETA_REFERENCE = { operatorAddress: BETA, moniker: "Beta", avatarUrl: "https://example.com/beta.png" };
const MILLISECONDS_PER_DAY = 86_400_000;

describe(ValidatorStakeService.name, () => {
  it("pages through a validator's delegators, largest first, valued at its exchange rate", async () => {
    const { service } = await setup();

    const first = await service.listDelegators(ALPHA, { limit: 2 });
    const second = await service.listDelegators(ALPHA, { limit: 2, before: first?.nextCursor as string });

    expect(first?.delegators).toEqual([
      { address: "akash1carol", amount: "540", share: 0.6 },
      { address: "akash1bob", amount: "180", share: 0.2 }
    ]);
    expect(second).toEqual({ delegators: [{ address: "akash1anna", amount: "180", share: 0.2 }], nextCursor: null });
  });

  it("pages through a validator's stake changes, newest first, naming the other validator of a redelegation", async () => {
    const { service, timeOf } = await setup();

    const first = await service.listChanges(ALPHA, { limit: 3 });
    const second = await service.listChanges(ALPHA, { limit: 3, before: first?.nextCursor as string });

    const at = (height: number) => ({ height, datetime: timeOf(height), txHash: `AB0${height}` });
    expect(first).toEqual({
      changes: [
        { type: "cancel_undelegation", delegator: "akash1bob", amount: "5", otherValidator: null, ...at(4) },
        { type: "undelegate", delegator: "akash1bob", amount: "30", otherValidator: null, ...at(4) },
        { type: "redelegate_out", delegator: "akash1anna", amount: "70", otherValidator: BETA_REFERENCE, ...at(3) }
      ],
      nextCursor: "3-0"
    });
    expect(second).toEqual({
      changes: [
        { type: "redelegate_in", delegator: "akash1anna", amount: "40", otherValidator: BETA_REFERENCE, ...at(2) },
        { type: "delegate", delegator: "akash1anna", amount: "100", otherValidator: null, ...at(1) }
      ],
      nextCursor: null
    });
  });

  it.each([
    ["delegate", ["delegate"]],
    ["undelegate", ["cancel_undelegation", "undelegate"]],
    ["redelegate", ["redelegate_out", "redelegate_in"]]
  ] as const)("lists only the changes of the kind %s", async (type, expected) => {
    const { service } = await setup();

    expect((await service.listChanges(ALPHA, { limit: 10, type }))?.changes.map(change => change.type)).toEqual(expected);
  });

  it("adds up the changes within the last days only", async () => {
    const { service } = await setup();

    expect(await service.listFlows(ALPHA, 30)).toEqual({
      delegated: "0",
      undelegated: "30",
      undelegationCancelled: "5",
      redelegatedIn: "40",
      redelegatedOut: "70",
      net: "-55",
      validators: [{ validator: BETA_REFERENCE, redelegatedIn: "40", redelegatedOut: "70", net: "-30" }]
    });
    expect(await service.listFlows(ALPHA, 60)).toMatchObject({ delegated: "100", net: "45" });
    expect(await service.listFlows(ALPHA, 1)).toMatchObject({ net: "0", validators: [] });
  });

  it("has nothing for a validator nobody stakes with and knows no unindexed one", async () => {
    const { service, db } = await setup();
    await db.insert(Validators).values({ operatorAddress: "akashvaloper1353ewfc0v7pnn3xre6v9lraghxrhenswydgsn4" });

    expect(await service.listDelegators("akashvaloper1353ewfc0v7pnn3xre6v9lraghxrhenswydgsn4", { limit: 5 })).toEqual({ delegators: [], nextCursor: null });
    expect(await service.listChanges("akashvaloper1353ewfc0v7pnn3xre6v9lraghxrhenswydgsn4", { limit: 5 })).toEqual({ changes: [], nextCursor: null });
    expect(await service.listFlows("akashvaloper1353ewfc0v7pnn3xre6v9lraghxrhenswydgsn4", 30)).toMatchObject({ net: "0", validators: [] });
    expect(await service.listDelegators(UNKNOWN, { limit: 5 })).toBeNull();
    expect(await service.listChanges(UNKNOWN, { limit: 5 })).toBeNull();
    expect(await service.listFlows(UNKNOWN, 30)).toBeNull();
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [StakeChanges, Delegations, Transactions, Blocks, Validators, Accounts]) await db.delete(table);

    const [alphaAccount, betaAccount] = [ALPHA, BETA].map(operatorToAccountAddress);
    const accounts = await db
      .insert(Accounts)
      .values([alphaAccount, betaAccount, "akash1anna", "akash1bob", "akash1carol"].map(address => ({ address })))
      .returning();
    const [alpha, beta, anna, bob, carol] = accounts.map(({ id }) => id);
    await db.insert(Validators).values([
      { operatorAddress: ALPHA, accountAddress: alphaAccount, moniker: "Alpha", tokens: "900", delegatorShares: "1000" },
      {
        operatorAddress: BETA,
        accountAddress: betaAccount,
        moniker: "Beta",
        keybaseAvatarUrl: "https://example.com/beta.png",
        tokens: "50",
        delegatorShares: "50"
      }
    ]);
    await db.insert(Delegations).values([
      { delegatorAccountId: anna, validatorOperatorAddress: ALPHA, shares: "200" },
      { delegatorAccountId: bob, validatorOperatorAddress: ALPHA, shares: "200" },
      { delegatorAccountId: carol, validatorOperatorAddress: ALPHA, shares: "600" },
      { delegatorAccountId: carol, validatorOperatorAddress: BETA, shares: "50" }
    ]);

    const now = Date.now();
    const times = new Map([45, 20, 10, 5].map((daysAgo, index) => [index + 1, new Date(now - daysAgo * MILLISECONDS_PER_DAY)]));
    await db.insert(Blocks).values([...times].map(([height, datetime]) => ({ height, datetime, hash: hashOf(height), proposerAddress: "AA", txCount: 1 })));
    await db
      .insert(Transactions)
      .values([...times.keys()].map(height => ({ height, index: 0, hash: hashOf(height), code: 0, gasUsed: 1, gasWanted: 1, fee: [] })));

    const atAlpha = { txIndex: 0, validatorAccountId: alpha };
    await db.insert(StakeChanges).values([
      { ...atAlpha, height: 1, ordinal: 0, type: "delegate", delegatorAccountId: anna, amount: "100" },
      { ...atAlpha, height: 2, ordinal: 1, type: "redelegate_in", delegatorAccountId: anna, otherValidatorAccountId: beta, amount: "40" },
      {
        ...atAlpha,
        height: 2,
        ordinal: 0,
        type: "redelegate_out",
        delegatorAccountId: anna,
        validatorAccountId: beta,
        otherValidatorAccountId: alpha,
        amount: "40"
      },
      { ...atAlpha, height: 3, ordinal: 0, type: "redelegate_out", delegatorAccountId: anna, otherValidatorAccountId: beta, amount: "70" },
      { ...atAlpha, height: 4, ordinal: 0, type: "undelegate", delegatorAccountId: bob, amount: "30" },
      { ...atAlpha, height: 4, ordinal: 1, type: "cancel_undelegation", delegatorAccountId: bob, amount: "5" }
    ]);

    return { service: new ValidatorStakeService(db), db, timeOf: (height: number) => times.get(height)?.toISOString() };
  }

  function hashOf(height: number) {
    return Buffer.from(`ab0${height}`, "hex");
  }
});
