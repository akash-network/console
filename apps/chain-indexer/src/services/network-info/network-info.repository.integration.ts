import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { NetworkInfo } from "@src/db/schema";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { NetworkInfoSnapshot } from "@src/services/network-info/network-info.repository";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

describe(NetworkInfoRepository.name, () => {
  it("finds nothing before the first snapshot", async () => {
    const { repository } = await setup();

    expect(await repository.findLatest()).toBeNull();
  });

  it("stores a snapshot and reads it back with its exact amounts", async () => {
    const { repository } = await setup();
    const snapshot = buildSnapshot({ height: 100 });

    expect(await repository.save(snapshot)).toBe(true);

    expect(await repository.findLatest()).toEqual({
      ...snapshot,
      bondedRatio: "0.244994437168883773",
      inflation: "0.040000000000000000",
      annualProvisions: "12042248122217.600000000000000000"
    });
  });

  it("replaces the snapshot with a newer one and keeps a single row", async () => {
    const { repository, db } = await setup();
    await repository.save(buildSnapshot({ height: 100 }));

    expect(await repository.save(buildSnapshot({ height: 101, bondedRatio: null }))).toBe(true);

    expect(await repository.findLatest()).toMatchObject({ height: 101, bondedRatio: null });
    expect(await db.select({ height: NetworkInfo.height }).from(NetworkInfo)).toEqual([{ height: 101 }]);
  });

  it("keeps the newer snapshot when an older height arrives after it", async () => {
    const { repository } = await setup();
    await repository.save(buildSnapshot({ height: 101 }));

    expect(await repository.save(buildSnapshot({ height: 100, inflation: "0.03" }))).toBe(false);

    expect(await repository.findLatest()).toMatchObject({ height: 101, inflation: "0.040000000000000000" });
  });

  async function setup() {
    const db: ChainDatabase = container.resolve(CHAIN_DB);
    await db.delete(NetworkInfo);
    return { repository: new NetworkInfoRepository(db), db };
  }

  function buildSnapshot(overrides: Partial<NetworkInfoSnapshot>): NetworkInfoSnapshot {
    return {
      height: 100,
      time: new Date("2026-12-20T20:46:00.245Z"),
      supply: [
        { denom: "uakt", amount: "301056205346583" },
        { denom: "uact", amount: "279419006920" }
      ],
      bondDenom: "uakt",
      bondedTokens: "73757095585086",
      notBondedTokens: "20047631883180",
      bondedRatio: "0.244994437168883773",
      inflation: "0.04",
      annualProvisions: "12042248122217.6",
      communityPool: [{ denom: "uakt", amount: "5168318435630.542321180886201885" }],
      params: { staking: { bond_denom: "uakt", unbonding_time: "1814400s" }, bank: { default_send_enabled: true } },
      software: { chainId: "akashnet-2", akash: "2.4.1", cosmosSdk: "0.53.9-akash.0", cometBft: "0.38.26" },
      ...overrides
    };
  }
});
