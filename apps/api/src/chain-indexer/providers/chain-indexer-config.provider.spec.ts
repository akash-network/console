import { container } from "tsyringe";
import { describe, expect, it } from "vitest";

import { CHAIN_INDEXER_CONFIG, createChainIndexerConfigInitializer } from "@src/chain-indexer/providers/chain-indexer-config.provider";
import { ON_APP_START } from "@src/core/providers/app-initializer";
import { RAW_APP_CONFIG } from "@src/core/providers/raw-app-config.provider";

describe(createChainIndexerConfigInitializer.name, () => {
  it("fails at start-up on a malformed CHAIN_INDEXER_API_BASE_URL instead of on the first request", async () => {
    const { startUp } = setup({ CHAIN_INDEXER_API_BASE_URL: "chain-indexer.internal" });

    await expect(startUp()).rejects.toThrow(/CHAIN_INDEXER_API_BASE_URL/);
  });

  it("starts with the url unset and leaves delegation off", async () => {
    const { startUp, config } = setup({});

    await expect(startUp()).resolves.toBeUndefined();
    expect(config().CHAIN_INDEXER_API_BASE_URL).toBeUndefined();
  });

  it("starts with a valid url and default request timeouts", async () => {
    const { startUp, config } = setup({ CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.internal" });

    await expect(startUp()).resolves.toBeUndefined();
    expect(config()).toEqual({
      CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.internal",
      CHAIN_INDEXER_REQUEST_TIMEOUT_MS: 10_000,
      CHAIN_INDEXER_SLOW_REQUEST_TIMEOUT_MS: 30_000
    });
  });

  it("fails at start-up when the chain database is chain-indexer's but no chain-indexer url is set", async () => {
    const { startUp } = setup({ CHAIN_DB_SOURCE: "chain-indexer" });

    await expect(startUp()).rejects.toThrow(/CHAIN_INDEXER_API_BASE_URL is required when CHAIN_DB_SOURCE is chain-indexer/);
  });

  it("starts with the chain database on chain-indexer once its url is set", async () => {
    const { startUp, config } = setup({ CHAIN_DB_SOURCE: "chain-indexer", CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.internal" });

    await expect(startUp()).resolves.toBeUndefined();
    expect(config().CHAIN_DB_SOURCE).toBe("chain-indexer");
  });

  it("treats an empty chain database source as the legacy indexer's", async () => {
    const { startUp, config } = setup({ CHAIN_DB_SOURCE: "" });

    await expect(startUp()).resolves.toBeUndefined();
    expect(config().CHAIN_DB_SOURCE).toBeUndefined();
  });

  it("fails at start-up on an unknown chain database source", async () => {
    const { startUp } = setup({ CHAIN_DB_SOURCE: "akash-indexer", CHAIN_INDEXER_API_BASE_URL: "https://chain-indexer.internal" });

    await expect(startUp()).rejects.toThrow(/CHAIN_DB_SOURCE/);
  });

  function setup(env: Record<string, string>) {
    const child = container.createChildContainer();
    child.register(RAW_APP_CONFIG, { useValue: env });
    const startUp = () => createChainIndexerConfigInitializer(child)[ON_APP_START]();
    return { startUp, config: () => child.resolve(CHAIN_INDEXER_CONFIG) };
  }
});
