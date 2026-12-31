import { container } from "tsyringe";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { createApp } from "@src/app";
import { NetworkInfoRepository } from "@src/services/network-info/network-info.repository";

const SOFTWARE = { chainId: "akashnet-2", akash: "2.4.1", cosmosSdk: "0.53.9-akash.0", cometBft: "0.38.26" };

describe("networkInfoRouter", () => {
  it("returns the latest network info snapshot", async () => {
    const { app, repository } = setup();
    repository.findLatest.mockResolvedValue({
      height: 42,
      time: new Date("2026-12-20T20:40:41.162Z"),
      supply: [{ denom: "uakt", amount: "300" }],
      bondDenom: "uakt",
      bondedTokens: "75",
      notBondedTokens: "20",
      bondedRatio: "0.250000000000000000",
      inflation: "0.040000000000000000",
      annualProvisions: "12.000000000000000000",
      communityPool: [{ denom: "uakt", amount: "5.500000000000000000" }],
      params: { staking: { bond_denom: "uakt" } },
      software: SOFTWARE
    });

    const response = await app.request("/v1/network-info");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        height: 42,
        time: "2026-12-20T20:40:41.162Z",
        supply: [{ denom: "uakt", amount: "300" }],
        bondDenom: "uakt",
        bonded: "75",
        notBonded: "20",
        bondedRatio: "0.250000000000000000",
        inflation: "0.040000000000000000",
        annualProvisions: "12.000000000000000000",
        communityPool: [{ denom: "uakt", amount: "5.500000000000000000" }],
        params: { staking: { bond_denom: "uakt" } },
        software: SOFTWARE
      }
    });
  });

  it("answers 404 until the jobs role has taken a snapshot", async () => {
    const { app, repository } = setup();
    repository.findLatest.mockResolvedValue(null);

    const response = await app.request("/v1/network-info");

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ message: "Network info is not available yet" });
  });

  it("is not served by a writer role", async () => {
    const { repository } = setup();
    const app = createApp("jobs");

    const response = await app.request("/v1/network-info");

    expect(response.status).toBe(404);
    expect(repository.findLatest).not.toHaveBeenCalled();
  });

  function setup() {
    const repository = mock<NetworkInfoRepository>();
    container.registerInstance(NetworkInfoRepository, repository);
    return { app: createApp("api"), repository };
  }
});
