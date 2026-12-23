import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { AccountBalances, Accounts, NetworkInfo } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe("tokens router", () => {
  it("lists the tokens with their supply", async () => {
    const { get } = await setup({ hasSupply: true });

    const { status, body } = await get("/v1/tokens");

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ height: 12, tokens: [{ denom: "uact", symbol: "ACT", supply: "75", communityPool: "4" }] });
  });

  it("has no tokens before the supply was read", async () => {
    const { get } = await setup({ hasSupply: false });

    expect((await get("/v1/tokens")).status).toBe(404);
  });

  it("lists the largest holders of a token", async () => {
    const { get } = await setup({ hasSupply: false });

    expect((await get("/v1/token-holders?denom=uact&limit=1")).body).toEqual({ data: [{ address: "akash1holder", amount: "70" }] });
  });

  it("refuses AKT, whose holders are ranked with their stake, and a missing or malformed token", async () => {
    const { get } = await setup({ hasSupply: false });

    expect((await get("/v1/token-holders?denom=uakt")).status).toBe(400);
    expect((await get("/v1/token-holders")).status).toBe(400);
    expect((await get("/v1/token-holders?denom=%00uact")).status).toBe(400);
    expect((await get("/v1/token-holders?denom=uact&limit=101")).status).toBe(400);
  });

  async function setup(input: { hasSupply: boolean }) {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    for (const table of [AccountBalances, Accounts, NetworkInfo]) await db.delete(table);

    const [{ id }] = await db.insert(Accounts).values({ address: "akash1holder" }).returning();
    await db.insert(AccountBalances).values({ accountId: id, denom: "uact", amount: "70" });
    if (input.hasSupply) {
      await db.insert(NetworkInfo).values({
        id: 1,
        height: 12,
        time: new Date("2026-12-22T00:00:00Z"),
        supply: [{ denom: "uact", amount: "75" }],
        bondDenom: "uakt",
        bondedTokens: "0",
        notBondedTokens: "0",
        inflation: "0",
        annualProvisions: "0",
        communityPool: [{ denom: "uact", amount: "4.500000000000000000" }],
        params: {},
        updatedAt: new Date()
      });
    }

    const app = createApp("api");
    return {
      get: async (path: string) => {
        const response = await app.request(path);
        return { status: response.status, body: (await response.json()) as { data: unknown } };
      }
    };
  }
});
