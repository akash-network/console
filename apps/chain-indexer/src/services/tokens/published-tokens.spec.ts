import { describe, expect, it } from "vitest";

import { PUBLISHED_TOKENS } from "@src/services/tokens/published-tokens";
import { denomOfPath } from "@src/services/tokens/token-denom";

describe("published tokens", () => {
  it("names each path once and one chain for each channel on it", () => {
    const paths = PUBLISHED_TOKENS.map(({ path }) => path);

    expect(new Set(paths).size).toBe(paths.length);
    for (const { path, route } of PUBLISHED_TOKENS) {
      expect(route, path).toHaveLength(path.match(/transfer\/channel-\d+\//g)?.length ?? 0);
    }
  });

  it("sees the same chain behind the same first channel", () => {
    const chainByChannel = new Map<string, string>();

    for (const { path, route } of PUBLISHED_TOKENS.filter(({ route }) => route.length > 0)) {
      const channel = path.split("/")[1];
      expect(route[0], path).toBe(chainByChannel.get(channel) ?? route[0]);
      chainByChannel.set(channel, route[0]);
    }
  });
});

describe(denomOfPath.name, () => {
  it("hashes the path of a token from another chain and keeps the name of one of Akash", () => {
    expect(denomOfPath("transfer/channel-9/transfer/channel-208/uusdc")).toBe("ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1");
    expect(denomOfPath("uakt")).toBe("uakt");
  });
});
