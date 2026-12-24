import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { createApp } from "@src/app";
import { NetworkInfo } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";

describe("GET /v1/network-info", () => {
  it("answers 404 before the jobs role has taken a snapshot", async () => {
    const { app } = await setup();

    const response = await app.request("/v1/network-info");

    expect(response.status).toBe(404);
  });

  it("serves the stored snapshot", async () => {
    const { app, db } = await setup();
    await db.insert(NetworkInfo).values({
      id: 1,
      height: 30_046_111,
      time: new Date("2026-12-20T20:46:00.245Z"),
      supply: [{ denom: "uakt", amount: "301056205346583" }],
      bondDenom: "uakt",
      bondedTokens: "73757095585086",
      notBondedTokens: "20047631883180",
      bondedRatio: "0.244994437168883773",
      inflation: "0.04",
      annualProvisions: "12042248122217.6",
      communityPool: [{ denom: "uakt", amount: "5168318435630.542321180886201885" }],
      params: { mint: { mint_denom: "uakt", blocks_per_year: "5256000" } }
    });

    const response = await app.request("/v1/network-info");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        height: 30_046_111,
        time: "2026-12-20T20:46:00.245Z",
        supply: [{ denom: "uakt", amount: "301056205346583" }],
        bondDenom: "uakt",
        bonded: "73757095585086",
        notBonded: "20047631883180",
        bondedRatio: "0.244994437168883773",
        inflation: "0.040000000000000000",
        annualProvisions: "12042248122217.600000000000000000",
        communityPool: [{ denom: "uakt", amount: "5168318435630.542321180886201885" }],
        params: { mint: { mint_denom: "uakt", blocks_per_year: "5256000" } },
        software: null
      }
    });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkInfo);
    return { app: createApp("api"), db };
  }
});
