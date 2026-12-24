import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { NetworkInfoRepository, NetworkInfoSnapshot } from "@src/services/network-info/network-info.repository";
import { denomOfPath } from "@src/services/tokens/token-denom";
import type { TokenRow, TokensRepository } from "@src/services/tokens/tokens.repository";
import { TokensService } from "@src/services/tokens/tokens.service";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const ATOM_PATH = "transfer/channel-17/uatom";
const UNKNOWN_PATH = "transfer/channel-999/uatom";

describe(TokensService.name, () => {
  it("describes a named token by its origin, supply, holders and price", async () => {
    const { service } = setup({
      supply: [{ denom: denomOfPath(ATOM_PATH), amount: "565808581" }],
      communityPool: [{ denom: denomOfPath(ATOM_PATH), amount: "81.900000000000000000" }],
      rows: [{ denom: denomOfPath(ATOM_PATH), path: ATOM_PATH, holderCount: 2646, priceUsd: "0.95411", pricedAt: NOW }]
    });

    expect(await service.list(NOW)).toEqual({
      height: 30_074_277,
      time: "2026-12-22T11:55:00.000Z",
      tokens: [
        {
          denom: denomOfPath(ATOM_PATH),
          path: ATOM_PATH,
          symbol: "ATOM",
          name: "Cosmos Hub Atom",
          decimals: 6,
          route: ["Cosmos Hub"],
          supply: "565808581",
          communityPool: "81",
          holders: 2646,
          priceUsd: 0.95411
        }
      ]
    });
  });

  it("does not name a token whose path no registry names, however familiar it sounds", async () => {
    const { service } = setup({
      rows: [{ denom: denomOfPath(UNKNOWN_PATH), path: UNKNOWN_PATH, holderCount: 1, priceUsd: null, pricedAt: null }]
    });

    expect((await service.list(NOW))?.tokens).toEqual([
      {
        denom: denomOfPath(UNKNOWN_PATH),
        path: UNKNOWN_PATH,
        symbol: null,
        name: null,
        decimals: null,
        route: [],
        supply: "0",
        communityPool: "0",
        holders: 1,
        priceUsd: null
      }
    ]);
  });

  it("lists by denom what has a supply before the job has seen it", async () => {
    const { service } = setup({
      supply: [
        { denom: "uakt", amount: "300" },
        { denom: denomOfPath(ATOM_PATH), amount: "5" },
        { denom: denomOfPath(UNKNOWN_PATH), amount: "7" }
      ]
    });

    const list = await service.list(NOW);

    expect(list?.tokens.map(({ denom }) => denom)).toEqual([...[denomOfPath(ATOM_PATH), denomOfPath(UNKNOWN_PATH)].sort(), "uakt"]);
    expect(list?.tokens.find(({ symbol }) => symbol === "ATOM")).toMatchObject({ path: ATOM_PATH, holders: null, priceUsd: null });
    expect(list?.tokens.find(({ supply }) => supply === "7")).toMatchObject({ path: null, symbol: null });
  });

  it("stops showing a price after a day without a newer one", async () => {
    const priceOf = async (pricedAt: string) => {
      const { service } = setup({ rows: [{ denom: "uakt", path: null, holderCount: 1, priceUsd: "0.35", pricedAt: new Date(pricedAt) }] });
      return (await service.list(NOW))?.tokens[0].priceUsd;
    };

    expect(await priceOf("2026-12-21T12:00:01.000Z")).toBe(0.35);
    expect(await priceOf("2026-12-21T12:00:00.000Z")).toBeNull();
  });

  it("has no list before the supply was read", async () => {
    const { service } = setup({ hasSnapshot: false });

    expect(await service.list()).toBeNull();
  });

  function setup(input: {
    supply?: NetworkInfoSnapshot["supply"];
    communityPool?: NetworkInfoSnapshot["communityPool"];
    rows?: TokenRow[];
    hasSnapshot?: boolean;
  }) {
    const repository = mock<TokensRepository>();
    repository.list.mockResolvedValue(input.rows ?? []);
    const networkInfo = mock<NetworkInfoRepository>();
    networkInfo.findLatest.mockResolvedValue(
      input.hasSnapshot === false
        ? null
        : mock<NetworkInfoSnapshot>({
            height: 30_074_277,
            time: new Date("2026-12-22T11:55:00.000Z"),
            supply: input.supply ?? [],
            communityPool: input.communityPool ?? []
          })
    );

    return { service: new TokensService(repository, networkInfo) };
  }
});
