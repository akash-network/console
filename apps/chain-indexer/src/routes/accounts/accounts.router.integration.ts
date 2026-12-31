import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { AccountDistribution, AccountRanks, Accounts, ActiveAccountCounts, NetworkInfo } from "@src/db/schema";
import type { GetAccountDistributionResponse, ListAccountsResponse } from "@src/http-schemas/accounts.schema";
import type { ActiveAccounts } from "@src/http-schemas/active-accounts.schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe("accounts router", () => {
  it("lists the largest accounts page by page with their share of the supply", async () => {
    const { get } = await setup({ totals: [500, 300, 100], supply: "1000" });

    const first = await get<ListAccountsResponse>("/v1/accounts?limit=2");
    const second = await get<ListAccountsResponse>(`/v1/accounts?limit=2&before=${first.body.data.nextCursor}`);

    expect(first.body.data).toEqual({
      height: 12,
      time: "2026-12-20T00:00:12.000Z",
      supply: "1000",
      accounts: [
        { rank: 1, address: "account1", isModuleAccount: true, available: "498", delegated: "1", unbonding: "1", total: "500", share: 0.5 },
        { rank: 2, address: "account2", isModuleAccount: false, available: "298", delegated: "1", unbonding: "1", total: "300", share: 0.3 }
      ],
      nextCursor: "2"
    });
    expect(second.body.data.accounts.map(({ rank }) => rank)).toEqual([3]);
    expect(second.body.data.nextCursor).toBeNull();
  });

  it("tells how the AKT is spread by size of holding and among the largest accounts", async () => {
    const { get } = await setup({ totals: [...Array(10).fill(50), 7, 3], supply: "1000" });

    const { body } = await get<GetAccountDistributionResponse>("/v1/account-distribution");

    expect(body.data).toEqual({
      height: 12,
      time: "2026-12-20T00:00:12.000Z",
      supply: "1000",
      accounts: 42,
      groups: [
        { minimum: "0", accounts: 40, amount: "100", share: 0.1 },
        { minimum: "1000000", accounts: 2, amount: "400", share: 0.4 }
      ],
      largest: [
        { accounts: 10, amount: "500", share: 0.5 },
        { accounts: 100, amount: "510", share: 0.51 },
        { accounts: 1000, amount: "510", share: 0.51 }
      ]
    });
  });

  it.each([{ supply: undefined }, { supply: "0" }])("gives no shares while the supply is $supply", async ({ supply }) => {
    const { get } = await setup({ totals: [500], supply });

    const { body } = await get<ListAccountsResponse>("/v1/accounts");

    expect(body.data.supply).toBe(supply ?? null);
    expect(body.data.accounts[0].share).toBeNull();
  });

  it("answers 404 until the accounts are ranked", async () => {
    const { get, db } = await setup({ totals: [], supply: "1000" });
    await db.delete(AccountDistribution);

    expect((await get("/v1/accounts")).status).toBe(404);
    expect((await get("/v1/account-distribution")).status).toBe(404);
  });

  it("lists how many accounts were active, day by day", async () => {
    const { get, db } = await setup({ totals: [], supply: "1000" });
    const counts = [
      { day: "2026-12-20", daily: 5, weekly: 20, monthly: 60, firstSeen: 2 },
      { day: "2026-12-21", daily: 6, weekly: 21, monthly: 61, firstSeen: 3 }
    ];
    await db.insert(ActiveAccountCounts).values(counts);

    const whole = await get<{ data: ActiveAccounts }>("/v1/active-accounts");
    const lastDay = await get<{ data: ActiveAccounts }>("/v1/active-accounts?days=1");

    expect(whole.body.data).toEqual({ startsOn: "2026-12-20", points: counts });
    expect(lastDay.body.data).toEqual({ startsOn: "2026-12-20", points: [counts[1]] });
  });

  it("lists no active accounts before a day is counted", async () => {
    const { get } = await setup({ totals: [], supply: "1000" });

    expect((await get<{ data: ActiveAccounts }>("/v1/active-accounts")).body.data).toEqual({ startsOn: null, points: [] });
  });

  it("refuses a cursor that is not a rank", async () => {
    const { get } = await setup({ totals: [], supply: "1000" });

    expect((await get("/v1/accounts?before=akash1")).status).toBe(400);
  });

  async function setup(input: { totals: number[]; supply?: string }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [ActiveAccountCounts, AccountRanks, AccountDistribution, NetworkInfo, Accounts]) {
      await db.delete(table);
    }

    await db.insert(AccountDistribution).values({
      id: 1,
      height: 12,
      time: new Date("2026-12-20T00:00:12Z"),
      groups: [
        { minimum: "0", accounts: 40, amount: "100" },
        { minimum: "1000000", accounts: 2, amount: "400" }
      ]
    });
    if (input.totals.length > 0) {
      const accounts = await db
        .insert(Accounts)
        .values(input.totals.map((_, index) => ({ address: `account${index + 1}`, isModuleAccount: index === 0 })))
        .returning();
      await db.insert(AccountRanks).values(
        input.totals.map((total, index) => ({
          rank: index + 1,
          accountId: accounts.find(({ address }) => address === `account${index + 1}`)!.id,
          available: String(total - 2),
          delegated: "1",
          unbonding: "1",
          total: String(total)
        }))
      );
    }
    if (input.supply !== undefined) {
      await db.insert(NetworkInfo).values({
        id: 1,
        height: 12,
        time: new Date("2026-12-20T00:00:12Z"),
        supply: [
          { denom: "uact", amount: "77" },
          { denom: "uakt", amount: input.supply }
        ],
        bondDenom: "uakt",
        bondedTokens: "1",
        notBondedTokens: "1",
        bondedRatio: null,
        inflation: "0",
        annualProvisions: "0",
        communityPool: [],
        params: {}
      });
    }

    const app = createApp("api");
    return {
      db,
      get: async <T>(path: string) => {
        const response = await app.request(path);
        const isJson = response.headers.get("content-type")?.includes("json");
        return { status: response.status, body: (isJson ? await response.json() : null) as T };
      }
    };
  }
});
