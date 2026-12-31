import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { IndexerState } from "@src/db/schema";
import type { AccountSeeder } from "@src/genesis/account-seeder.service";
import type { BalanceSnapshot } from "@src/genesis/balance-snapshot";
import type { BalanceSnapshotSeeder } from "@src/genesis/balance-snapshot-seeder.service";
import type { BalanceSnapshotSource } from "@src/genesis/balance-snapshot-source";
import type { BankSeeder } from "@src/genesis/bank-seeder.service";
import { GenesisImportService } from "@src/genesis/genesis-import.service";
import { GenesisMidChainError } from "@src/genesis/genesis-mid-chain-error";
import type { GenesisSource } from "@src/genesis/genesis-source";
import type { StakingSeeder } from "@src/genesis/staking-seeder.service";
import type { ChainDatabase } from "@src/providers/db.provider";
import type { LoggerService } from "@src/providers/logging.provider";

import { buildParsedGenesis } from "@test/fakes/genesis-fixtures";

describe(GenesisImportService.name, () => {
  it("rejects a fresh start that is not at the genesis height", async () => {
    const { service, accountSeeder } = setup();

    await expect(service.ensureSeeded(500)).rejects.toBeInstanceOf(GenesisMidChainError);
    expect(accountSeeder.intern).not.toHaveBeenCalled();
  });

  it("skips seeding when the genesis marker already exists", async () => {
    const { service, accountSeeder, bankSeeder, stakingSeeder } = setup({ existingMarker: true });

    await service.ensureSeeded(1);

    expect(accountSeeder.intern).not.toHaveBeenCalled();
    expect(bankSeeder.seed).not.toHaveBeenCalled();
    expect(stakingSeeder.seed).not.toHaveBeenCalled();
  });

  it("accepts a start above the genesis height once the marker exists, so a backfilled database can keep the flag on", async () => {
    const { service, accountSeeder } = setup({ existingMarker: true });

    await expect(service.ensureSeeded(500)).resolves.toBeUndefined();
    expect(accountSeeder.intern).not.toHaveBeenCalled();
  });

  it("seeds all modules in one transaction and claims the marker at the genesis height", async () => {
    const { service, accountSeeder, bankSeeder, stakingSeeder, markerInserts } = setup();

    await service.ensureSeeded(1);

    expect(accountSeeder.intern).toHaveBeenCalledTimes(1);
    expect(bankSeeder.seed).toHaveBeenCalledTimes(1);
    expect(stakingSeeder.seed).toHaveBeenCalledTimes(1);
    expect(markerInserts).toEqual([expect.objectContaining({ stream: "genesis", lastHeight: 1 })]);
  });

  it("seeds the balance snapshot of the genesis chain after the genesis balances", async () => {
    const snapshot: BalanceSnapshot = { chainId: "sandbox-2", height: 5000, balances: [] };
    const { service, bankSeeder, balanceSnapshotSource, balanceSnapshotSeeder, tx, logger } = setup({ snapshot });

    await service.ensureSeeded(1);

    expect(balanceSnapshotSource.read).toHaveBeenCalledWith("sandbox-2");
    expect(balanceSnapshotSeeder.seed).toHaveBeenCalledWith(tx, buildParsedGenesis(), snapshot);
    expect(bankSeeder.seed.mock.invocationCallOrder[0]).toBeLessThan(balanceSnapshotSeeder.seed.mock.invocationCallOrder[0]);
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "GENESIS_SEEDED", balanceSnapshotHeight: 5000 }));
  });

  it("seeds no balance snapshot on a network that has none", async () => {
    const { service, bankSeeder, balanceSnapshotSeeder, logger } = setup();

    await service.ensureSeeded(1);

    expect(bankSeeder.seed).toHaveBeenCalledTimes(1);
    expect(balanceSnapshotSeeder.seed).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ event: "GENESIS_SEEDED", balanceSnapshotHeight: null }));
  });

  it("claims no marker and seeds nothing when the balance snapshot cannot be read", async () => {
    const { service, balanceSnapshotSource, accountSeeder, markerInserts } = setup();
    balanceSnapshotSource.read.mockRejectedValue(new Error("BALANCE_SNAPSHOT_FILE is required"));

    await expect(service.ensureSeeded(1)).rejects.toThrow("BALANCE_SNAPSHOT_FILE is required");
    expect(markerInserts).toEqual([]);
    expect(accountSeeder.intern).not.toHaveBeenCalled();
  });

  it("does not read the balance snapshot once the marker exists", async () => {
    const { service, balanceSnapshotSource } = setup({ existingMarker: true });

    await service.ensureSeeded(1);

    expect(balanceSnapshotSource.read).not.toHaveBeenCalled();
  });

  it("still seeds when the genesis has unmodeled account types", async () => {
    const { service, source, accountSeeder } = setup();
    source.fetchGenesis.mockResolvedValue({ ...buildParsedGenesis(), unknownAccountTypes: ["/cosmos.auth.v1beta1.SomethingNew"] });

    await service.ensureSeeded(1);

    expect(accountSeeder.intern).toHaveBeenCalledTimes(1);
  });

  it("does not seed when another writer claimed the marker first", async () => {
    const { service, accountSeeder, bankSeeder } = setup({ claimReturnsEmpty: true });

    await service.ensureSeeded(1);

    expect(accountSeeder.intern).not.toHaveBeenCalled();
    expect(bankSeeder.seed).not.toHaveBeenCalled();
  });

  describe("hasSeeded", () => {
    it("reports true when the genesis marker exists", async () => {
      const { service } = setup({ existingMarker: true });

      expect(await service.hasSeeded()).toBe(true);
    });

    it("reports false when the genesis marker is absent", async () => {
      const { service } = setup();

      expect(await service.hasSeeded()).toBe(false);
    });
  });

  describe("seedValidatorPowers", () => {
    it("seeds the voting powers alone, also when the genesis was seeded before", async () => {
      const { service, stakingSeeder, markerInserts, tx } = setup({ existingMarker: true });

      await service.seedValidatorPowers(1);

      expect(stakingSeeder.seedValidatorPowers).toHaveBeenCalledWith(tx, expect.objectContaining({ initialHeight: 1 }));
      expect(stakingSeeder.seed).not.toHaveBeenCalled();
      expect(markerInserts).toEqual([]);
    });

    it("seeds nothing for a replay that starts after the genesis", async () => {
      const { service, stakingSeeder } = setup({ existingMarker: true });

      await service.seedValidatorPowers(2);

      expect(stakingSeeder.seedValidatorPowers).not.toHaveBeenCalled();
    });
  });

  function setup(input?: { existingMarker?: boolean; claimReturnsEmpty?: boolean; snapshot?: BalanceSnapshot }) {
    const source = mock<GenesisSource>();
    source.fetchGenesis.mockResolvedValue(buildParsedGenesis());

    const accountSeeder = mock<AccountSeeder>();
    accountSeeder.intern.mockResolvedValue(new Map([["akash1base", 1]]));
    const bankSeeder = mock<BankSeeder>();
    const stakingSeeder = mock<StakingSeeder>();
    const balanceSnapshotSource = mock<BalanceSnapshotSource>();
    balanceSnapshotSource.read.mockResolvedValue(input?.snapshot ?? null);
    const balanceSnapshotSeeder = mock<BalanceSnapshotSeeder>();
    const logger = mock<LoggerService>();

    const markerInserts: Record<string, unknown>[] = [];
    const txFake = {
      insert: (table: unknown) => ({
        values: (row: Record<string, unknown>) => {
          if (table === IndexerState) {
            markerInserts.push(row);
          }
          return { onConflictDoNothing: () => ({ returning: () => Promise.resolve(input?.claimReturnsEmpty ? [] : [row]) }) };
        }
      })
    };

    const dbFake = {
      select: () => ({ from: () => ({ where: () => Promise.resolve(input?.existingMarker ? [{ stream: "genesis", lastHeight: 1 }] : []) }) }),
      transaction: (callback: (tx: unknown) => Promise<void>) => callback(txFake)
    };

    const service = new GenesisImportService(
      dbFake as unknown as ChainDatabase,
      source,
      accountSeeder,
      bankSeeder,
      balanceSnapshotSource,
      balanceSnapshotSeeder,
      stakingSeeder,
      logger
    );
    return { service, source, accountSeeder, bankSeeder, balanceSnapshotSource, balanceSnapshotSeeder, stakingSeeder, markerInserts, tx: txFake, logger };
  }
});
