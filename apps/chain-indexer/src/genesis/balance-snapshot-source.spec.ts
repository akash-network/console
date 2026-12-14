import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { EnvConfig } from "@src/config/env.config";
import { BalanceSnapshotSource } from "@src/genesis/balance-snapshot-source";
import type { LoggerService } from "@src/providers/logging.provider";

describe(BalanceSnapshotSource.name, () => {
  it("reads the snapshot file of a network that needs one", async () => {
    const { source, logger, path } = await setup({ network: "mainnet", snapshot: rawSnapshot() });

    await expect(source.read("akashnet-2")).resolves.toEqual({
      chainId: "akashnet-2",
      height: 5629650,
      balances: [{ address: "akash1alice", coins: [{ denom: "uakt", amount: "100" }] }]
    });
    expect(logger.info).toHaveBeenCalledWith({ event: "BALANCE_SNAPSHOT_FILE_READ", path, bytes: JSON.stringify(rawSnapshot()).length });
  });

  it("resolves to null without reading a file on a network that needs no snapshot", async () => {
    const { source, logger } = await setup({ network: "sandbox", snapshot: rawSnapshot() });

    await expect(source.read("sandbox-2")).resolves.toBeNull();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("rejects when a network that needs a snapshot has no file configured", async () => {
    const { source } = await setup({ network: "mainnet" });

    await expect(source.read("akashnet-2")).rejects.toThrow(
      "BALANCE_SNAPSHOT_FILE is required to seed balances on mainnet: the chain emitted no coin events before height 5629650, so the ledger starts from the chain's balances at that height"
    );
  });

  it("rejects a snapshot of another chain", async () => {
    const { source } = await setup({ network: "mainnet", snapshot: rawSnapshot({ chain_id: "sandbox-2" }) });

    await expect(source.read("akashnet-2")).rejects.toThrow('Balance snapshot chain_id "sandbox-2" does not match the genesis chain_id "akashnet-2"');
  });

  it("rejects a snapshot taken at another height", async () => {
    const { source } = await setup({ network: "mainnet", snapshot: rawSnapshot({ height: 5629651 }) });

    await expect(source.read("akashnet-2")).rejects.toThrow("Balance snapshot is for height 5629651, but mainnet needs the balances at height 5629650");
  });

  it("rejects a snapshot whose balances do not add up to its supply", async () => {
    const { source } = await setup({ network: "mainnet", snapshot: rawSnapshot({ supply: [{ denom: "uakt", amount: "101" }] }) });

    await expect(source.read("akashnet-2")).rejects.toThrow("Balance snapshot holds 100 uakt but states a supply of 101");
  });

  function rawSnapshot(overrides?: Record<string, unknown>) {
    return {
      chain_id: "akashnet-2",
      height: 5629650,
      supply: [{ denom: "uakt", amount: "100" }],
      balances: [{ address: "akash1alice", coins: [{ denom: "uakt", amount: "100" }] }],
      ...overrides
    };
  }

  async function setup(input: { network: EnvConfig["NETWORK"]; snapshot?: Record<string, unknown> }) {
    const path = input.snapshot ? join(await mkdtemp(join(tmpdir(), "balance-snapshot-")), "snapshot.json") : undefined;
    if (path) {
      await writeFile(path, JSON.stringify(input.snapshot));
    }
    const logger = mock<LoggerService>();
    const source = new BalanceSnapshotSource(mock<EnvConfig>({ NETWORK: input.network, BALANCE_SNAPSHOT_FILE: path }), logger);
    return { source, logger, path };
  }
});
