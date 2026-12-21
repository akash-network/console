import { mock } from "@akashnetwork/dev-config/test/mock";
import type {
  CosmosHttpService,
  HeldBalance,
  HoldHttpService,
  RestCosmosBankBalancesResponse,
  RestCosmosStakingDelegationsResponse,
  RestCosmosStakingUnbondingDelegationsResponse
} from "@akashnetwork/http-sdk";
import { afterEach, describe, expect, it, vi } from "bun:test";

import type { BlockRepository } from "@src/chain/repositories/block.repository";
import type { CreateLogger } from "@src/core";
import type { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import type { FrozenWalletDayRepository } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import type { OwnerFreezeRepository } from "@src/dashboard/repositories/owner-freeze/owner-freeze.repository";
import type { DayRepository } from "@src/gpu/repositories/day.repository";
import { FrozenWalletSnapshotService } from "./frozen-wallet-snapshot.service";

import { mockConfigService } from "@test/mocks/config-service.mock";
import { createAkashAddress } from "@test/seeders/akash-address.seeder";

type WalletOnChain = {
  address: string;
  balances?: { denom: string; amount: string }[];
  delegations?: { denom: string; amount: string }[];
  unbondingEntries?: string[][];
};

type PastDay = { date: string; lastBlockHeight: number; wallets?: WalletOnChain[]; heldBalances?: HeldBalance[]; ownerFreezeCount?: number };

const LATEST_PROCESSED_HEIGHT = 29_911_350;

describe(FrozenWalletSnapshotService.name, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("takeSnapshot", () => {
    it("stores the frozen wallets and the AKT they own as the figures of the current UTC day", async () => {
      const first = aWallet({
        balances: [{ denom: "uakt", amount: "1000" }],
        delegations: [
          { denom: "uakt", amount: "20000" },
          { denom: "uakt", amount: "5000" }
        ],
        unbondingEntries: [["300000", "40000"], ["2000"]]
      });
      const second = aWallet({
        balances: [{ denom: "uakt", amount: "7" }],
        delegations: [{ denom: "uakt", amount: "11" }],
        unbondingEntries: [["13"]]
      });
      const { service, frozenWalletDayRepository } = setup({
        now: "2026-12-09T23:59:59.000Z",
        wallets: [first, second],
        heldBalances: [
          { address: first.address, coins: [{ denom: "uakt", amount: "6000000" }] },
          { address: second.address, coins: [{ denom: "uakt", amount: "500000" }] }
        ]
      });

      const snapshot = await service.takeSnapshot();

      const expected = {
        network: "mainnet",
        date: "2026-12-09",
        walletCount: 2,
        ownerFrozenWalletCount: 0,
        liquidUakt: 1007,
        stakedUakt: 25011,
        unbondingUakt: 342013,
        heldUakt: 6500000
      };
      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith(expected);
      expect(snapshot).toEqual(expected);
    });

    it("counts only AKT among the coins a wallet owns and the coins held for it", async () => {
      const wallet = aWallet({
        balances: [
          { denom: "uact", amount: "900" },
          { denom: "uakt", amount: "5" },
          { denom: "ibc/170C677610AC31DF0904FFE09CD3B5C657492170E7E52372E48756B71E56F2F1", amount: "70" }
        ],
        delegations: [{ denom: "uakt", amount: "3" }]
      });
      const { service } = setup({
        wallets: [wallet],
        heldBalances: [
          {
            address: wallet.address,
            coins: [
              { denom: "uact", amount: "1000" },
              { denom: "uakt", amount: "40" }
            ]
          }
        ]
      });

      const snapshot = await service.takeSnapshot();

      expect(snapshot).toMatchObject({ liquidUakt: 5, stakedUakt: 3, unbondingUakt: 0, heldUakt: 40 });
    });

    it("leaves out AKT the hold module keeps for a wallet that is not frozen", async () => {
      const frozen = aWallet({});
      const { service } = setup({
        wallets: [frozen],
        heldBalances: [
          { address: frozen.address, coins: [{ denom: "uakt", amount: "319005975237" }] },
          { address: createAkashAddress(), coins: [{ denom: "uakt", amount: "24553094068" }] }
        ]
      });

      const snapshot = await service.takeSnapshot();

      expect(snapshot).toMatchObject({ walletCount: 1, heldUakt: 319005975237 });
    });

    it("stores how many wallets their owners have frozen since mainnet allowed it", async () => {
      const { service, frozenWalletDayRepository, ownerFreezeRepository } = setup({
        now: "2026-12-10T14:00:00.000Z",
        wallets: [aWallet({}), aWallet({}), aWallet({})],
        ownerFreezeCount: 2
      });

      await service.takeSnapshot();

      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ walletCount: 3, ownerFrozenWalletCount: 2 }));
      expect(ownerFreezeRepository.countBetweenHeights).toHaveBeenCalledExactlyOnceWith({ firstHeight: 29_880_227, lastHeight: LATEST_PROCESSED_HEIGHT });
    });

    it("reads every figure at the latest block the indexer has processed", async () => {
      const wallet = aWallet({ balances: [{ denom: "uakt", amount: "4" }] });
      const height = 29_912_004;
      const { service, holdHttpService, cosmosHttpService, ownerFreezeRepository } = setup({ latestProcessedHeight: height, wallets: [wallet] });

      const snapshot = await service.takeSnapshot();

      expect(snapshot).toMatchObject({ walletCount: 1, liquidUakt: 4 });
      expect(holdHttpService.getFrozenWallets).toHaveBeenCalledExactlyOnceWith({ height });
      expect(holdHttpService.getHeldBalances).toHaveBeenCalledExactlyOnceWith({ height });
      expect(cosmosHttpService.getBankBalancesByAddress).toHaveBeenCalledExactlyOnceWith(wallet.address, { height });
      expect(cosmosHttpService.getStakingDelegationsByAddress).toHaveBeenCalledExactlyOnceWith(wallet.address, { height });
      expect(cosmosHttpService.getStakingUnbondingDelegationsByAddress).toHaveBeenCalledExactlyOnceWith(wallet.address, { height });
      expect(ownerFreezeRepository.countBetweenHeights).toHaveBeenCalledExactlyOnceWith({ firstHeight: 29_880_227, lastHeight: height });
    });

    it("stores zeros when no wallet is frozen and nothing is held", async () => {
      const { service, frozenWalletDayRepository, cosmosHttpService } = setup({ now: "2026-12-10T00:00:00.000Z" });

      await service.takeSnapshot();

      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith({
        network: "mainnet",
        date: "2026-12-10",
        walletCount: 0,
        ownerFrozenWalletCount: 0,
        liquidUakt: 0,
        stakedUakt: 0,
        unbondingUakt: 0,
        heldUakt: 0
      });
      expect(cosmosHttpService.getBankBalancesByAddress).not.toHaveBeenCalled();
    });

    it("names the network the snapshot was read from", async () => {
      const { service, frozenWalletDayRepository } = setup({ network: "sandbox" });

      await service.takeSnapshot();

      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ network: "sandbox" }));
    });

    it("looks up at most five wallets at a time", async () => {
      const wallets = Array.from({ length: 12 }, () => aWallet({ balances: [{ denom: "uakt", amount: "1" }] }));
      const { service, cosmosHttpService } = setup({ wallets });
      let pendingLookups = 0;
      let maxPendingLookups = 0;
      cosmosHttpService.getBankBalancesByAddress.mockImplementation(async () => {
        pendingLookups++;
        maxPendingLookups = Math.max(maxPendingLookups, pendingLookups);
        await Promise.resolve();
        pendingLookups--;

        return { balances: [{ denom: "uakt", amount: "1" }], pagination: { next_key: null, total: 1 } };
      });

      const snapshot = await service.takeSnapshot();

      expect(maxPendingLookups).toBe(5);
      expect(snapshot.liquidUakt).toBe(12);
    });

    it("stores nothing when a wallet cannot be read", async () => {
      const wallet = aWallet({});
      const { service, frozenWalletDayRepository, cosmosHttpService } = setup({ wallets: [wallet] });
      cosmosHttpService.getStakingUnbondingDelegationsByAddress.mockRejectedValue(new Error("node unavailable"));

      await expect(service.takeSnapshot()).rejects.toThrow("node unavailable");

      expect(frozenWalletDayRepository.upsert).not.toHaveBeenCalled();
    });

    it("computes and logs the figures without storing them on a dry run", async () => {
      const wallet = aWallet({ balances: [{ denom: "uakt", amount: "9" }] });
      const { service, frozenWalletDayRepository, logger } = setup({ now: "2026-12-09T12:00:00.000Z", wallets: [wallet] });

      const snapshot = await service.takeSnapshot({ dryRun: true });

      expect(frozenWalletDayRepository.upsert).not.toHaveBeenCalled();
      expect(snapshot).toMatchObject({ walletCount: 1, liquidUakt: 9 });
      expect(logger.info).toHaveBeenCalledWith({
        event: "FROZEN_WALLETS_SNAPSHOT_TAKEN",
        network: "mainnet",
        date: "2026-12-09",
        walletCount: 1,
        ownerFrozenWalletCount: 0,
        liquidUakt: 9,
        stakedUakt: 0,
        unbondingUakt: 0,
        heldUakt: 0,
        height: LATEST_PROCESSED_HEIGHT,
        dryRun: true
      });
    });

    it("logs a stored snapshot", async () => {
      const { service, logger } = setup({ now: "2026-12-09T12:00:00.000Z" });

      await service.takeSnapshot();

      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: "FROZEN_WALLETS_SNAPSHOT_TAKEN", date: "2026-12-09", height: LATEST_PROCESSED_HEIGHT, dryRun: false })
      );
    });
  });

  describe("backfill", () => {
    it("stores the figures of each completed day as the chain had them at the day's last block", async () => {
      const unbonded = aWallet({ delegations: [{ denom: "uakt", amount: "2094717" }], unbondingEntries: [["92546"]] });
      const released = aWallet({ balances: [{ denom: "uakt", amount: "88" }] });
      const { service, frozenWalletDayRepository } = setup({
        now: "2026-12-10T03:45:00.000Z",
        completedDays: [
          {
            date: "2026-11-30",
            lastBlockHeight: 29753687,
            wallets: [unbonded, released],
            heldBalances: [{ address: unbonded.address, coins: [{ denom: "uakt", amount: "292543" }] }]
          },
          {
            date: "2026-12-01",
            lastBlockHeight: 29768360,
            wallets: [{ ...unbonded, delegations: [], unbondingEntries: [["92546"], ["2094717"]] }],
            heldBalances: [{ address: unbonded.address, coins: [{ denom: "uakt", amount: "301000" }] }]
          }
        ]
      });

      const result = await service.backfill({ from: new Date("2026-11-30") });

      expect(result).toEqual({ dayCount: 2 });
      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledTimes(2);
      expect(frozenWalletDayRepository.upsert).toHaveBeenNthCalledWith(1, {
        network: "mainnet",
        date: "2026-11-30",
        walletCount: 2,
        ownerFrozenWalletCount: 0,
        liquidUakt: 88,
        stakedUakt: 2094717,
        unbondingUakt: 92546,
        heldUakt: 292543
      });
      expect(frozenWalletDayRepository.upsert).toHaveBeenNthCalledWith(2, {
        network: "mainnet",
        date: "2026-12-01",
        walletCount: 1,
        ownerFrozenWalletCount: 0,
        liquidUakt: 0,
        stakedUakt: 0,
        unbondingUakt: 2187263,
        heldUakt: 301000
      });
    });

    it("counts the wallets frozen by their owner up to each day's last block", async () => {
      const { service, frozenWalletDayRepository, ownerFreezeRepository } = setup({
        completedDays: [
          { date: "2026-12-09", lastBlockHeight: 29885765, ownerFreezeCount: 1 },
          { date: "2026-12-10", lastBlockHeight: 29900401, ownerFreezeCount: 4 }
        ]
      });

      await service.backfill();

      expect(frozenWalletDayRepository.upsert).toHaveBeenNthCalledWith(1, expect.objectContaining({ date: "2026-12-09", ownerFrozenWalletCount: 1 }));
      expect(frozenWalletDayRepository.upsert).toHaveBeenNthCalledWith(2, expect.objectContaining({ date: "2026-12-10", ownerFrozenWalletCount: 4 }));
      expect(ownerFreezeRepository.countBetweenHeights).toHaveBeenNthCalledWith(1, { firstHeight: 29_880_227, lastHeight: 29885765 });
      expect(ownerFreezeRepository.countBetweenHeights).toHaveBeenNthCalledWith(2, { firstHeight: 29_880_227, lastHeight: 29900401 });
    });

    it("reads the completed days of the requested range", async () => {
      const { service, dayRepository } = setup({ completedDays: [{ date: "2026-12-02", lastBlockHeight: 29783072 }] });
      const from = new Date("2026-12-02");
      const to = new Date("2026-12-04");

      await service.backfill({ from, to });

      expect(dayRepository.findCompletedDaysBetween).toHaveBeenCalledExactlyOnceWith(from, to);
    });

    it("starts on the day mainnet froze its first wallets when no first day is given", async () => {
      const { service, dayRepository, frozenWalletDayRepository } = setup({ completedDays: [{ date: "2026-12-09", lastBlockHeight: 29885765 }] });

      expect(await service.backfill()).toEqual({ dayCount: 1 });

      expect(dayRepository.findCompletedDaysBetween).toHaveBeenCalledExactlyOnceWith(new Date("2026-12-09T00:00:00.000Z"), undefined);
      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ date: "2026-12-09" }));
    });

    it("stores nothing when the range has no completed day", async () => {
      const { service, frozenWalletDayRepository, holdHttpService } = setup({ completedDays: [] });

      expect(await service.backfill({ from: new Date("2026-12-10") })).toEqual({ dayCount: 0 });

      expect(frozenWalletDayRepository.upsert).not.toHaveBeenCalled();
      expect(holdHttpService.getFrozenWallets).not.toHaveBeenCalled();
    });

    it("computes and logs each day without storing it on a dry run", async () => {
      const wallet = aWallet({ balances: [{ denom: "uakt", amount: "9" }] });
      const { service, frozenWalletDayRepository, logger } = setup({
        completedDays: [{ date: "2026-12-03", lastBlockHeight: 29797785, wallets: [wallet] }]
      });

      const result = await service.backfill({ from: new Date("2026-12-03"), dryRun: true });

      expect(result).toEqual({ dayCount: 1 });
      expect(frozenWalletDayRepository.upsert).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledExactlyOnceWith({
        event: "FROZEN_WALLETS_SNAPSHOT_BACKFILLED",
        network: "mainnet",
        date: "2026-12-03",
        walletCount: 1,
        ownerFrozenWalletCount: 0,
        liquidUakt: 9,
        stakedUakt: 0,
        unbondingUakt: 0,
        heldUakt: 0,
        height: 29797785,
        dryRun: true
      });
    });

    it("logs a stored day", async () => {
      const { service, logger } = setup({ completedDays: [{ date: "2026-12-03", lastBlockHeight: 29797785 }] });

      await service.backfill({ from: new Date("2026-12-03") });

      expect(logger.info).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ event: "FROZEN_WALLETS_SNAPSHOT_BACKFILLED", date: "2026-12-03", height: 29797785, dryRun: false })
      );
    });

    it("keeps the days stored before a day the node no longer has the state of", async () => {
      const { service, frozenWalletDayRepository, holdHttpService } = setup({
        completedDays: [
          { date: "2026-12-01", lastBlockHeight: 29768360 },
          { date: "2026-12-02", lastBlockHeight: 29783072 },
          { date: "2026-12-03", lastBlockHeight: 29797785 }
        ]
      });
      holdHttpService.getHeldBalances.mockImplementation(async at => {
        if (at?.height === 29783072) throw new Error("failed to load state at height 29783072");

        return [];
      });

      await expect(service.backfill({ from: new Date("2026-12-01") })).rejects.toThrow("failed to load state at height 29783072");

      expect(frozenWalletDayRepository.upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ date: "2026-12-01" }));
    });
  });

  function setup(
    input: {
      now?: string;
      latestProcessedHeight?: number;
      network?: "mainnet" | "sandbox" | "testnet";
      wallets?: WalletOnChain[];
      heldBalances?: HeldBalance[];
      ownerFreezeCount?: number;
      completedDays?: PastDay[];
    } = {}
  ) {
    if (input.now) vi.useFakeTimers({ now: new Date(input.now) });

    const completedDays = input.completedDays ?? [];
    const latestProcessedHeight = input.latestProcessedHeight ?? LATEST_PROCESSED_HEIGHT;
    const stateAt = (at?: { height: number }) => (at?.height === latestProcessedHeight ? input : completedDays.find(day => day.lastBlockHeight === at?.height));
    const walletsAt = (at?: { height: number }) => stateAt(at)?.wallets ?? [];
    const findWallet = (address: string, at?: { height: number }) => walletsAt(at).find(wallet => wallet.address === address);
    const dayRepository = mock<DayRepository>();
    const blockRepository = mock<BlockRepository>();
    const holdHttpService = mock<HoldHttpService>();
    const cosmosHttpService = mock<CosmosHttpService>();
    const frozenWalletDayRepository = mock<FrozenWalletDayRepository>();
    const ownerFreezeRepository = mock<OwnerFreezeRepository>();
    const coreConfig = mockConfigService<CoreConfigService>({ NETWORK: input.network ?? "mainnet" });
    const logger = mock<ReturnType<CreateLogger>>();
    const createLogger = vi.fn<CreateLogger>(() => logger);

    dayRepository.findCompletedDaysBetween.mockResolvedValue(
      completedDays.map(day => ({
        date: new Date(day.date),
        firstBlockHeight: day.lastBlockHeight - 14_000,
        lastBlockHeight: day.lastBlockHeight,
        aktPrice: null
      }))
    );
    blockRepository.getLatestProcessedHeight.mockResolvedValue(latestProcessedHeight);
    ownerFreezeRepository.countBetweenHeights.mockImplementation(async ({ lastHeight }) => stateAt({ height: lastHeight })?.ownerFreezeCount ?? 0);
    holdHttpService.getFrozenWallets.mockImplementation(async at => walletsAt(at).map(wallet => wallet.address));
    holdHttpService.getHeldBalances.mockImplementation(async at => stateAt(at)?.heldBalances ?? []);
    cosmosHttpService.getBankBalancesByAddress.mockImplementation(async (address, at) =>
      mock<RestCosmosBankBalancesResponse>({ balances: findWallet(address, at)?.balances ?? [] })
    );
    cosmosHttpService.getStakingDelegationsByAddress.mockImplementation(async (address, at) =>
      mock<RestCosmosStakingDelegationsResponse>({
        delegation_responses: (findWallet(address, at)?.delegations ?? []).map(balance => ({
          delegation: { delegator_address: address, validator_address: "akashvaloper1validator", shares: balance.amount },
          balance
        }))
      })
    );
    cosmosHttpService.getStakingUnbondingDelegationsByAddress.mockImplementation(async (address, at) =>
      mock<RestCosmosStakingUnbondingDelegationsResponse>({
        unbonding_responses: (findWallet(address, at)?.unbondingEntries ?? []).map(entries => ({
          delegator_address: address,
          validator_address: "akashvaloper1validator",
          entries: entries.map(balance => ({
            creation_height: "29807586",
            completion_time: "2026-12-25T16:02:14Z",
            initial_balance: "999999999999",
            balance
          }))
        }))
      })
    );

    const service = new FrozenWalletSnapshotService(
      holdHttpService,
      cosmosHttpService,
      frozenWalletDayRepository,
      ownerFreezeRepository,
      dayRepository,
      blockRepository,
      coreConfig,
      createLogger
    );

    return { service, holdHttpService, cosmosHttpService, frozenWalletDayRepository, ownerFreezeRepository, dayRepository, logger };
  }
});

function aWallet(holdings: Omit<WalletOnChain, "address">): WalletOnChain {
  return { address: createAkashAddress(), ...holdings };
}
