import { CosmosHttpService, HoldHttpService } from "@akashnetwork/http-sdk";
import { chunk, sumBy } from "lodash";
import { inject, singleton } from "tsyringe";

import { BlockRepository } from "@src/chain/repositories/block.repository";
import { type CreateLogger, LOGGER_FACTORY } from "@src/core";
import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FrozenWalletDayRepository, type FrozenWalletsOfDay } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import { OwnerFreezeRepository } from "@src/dashboard/repositories/owner-freeze/owner-freeze.repository";
import { DayRepository } from "@src/gpu/repositories/day.repository";

const MAX_CONCURRENT_WALLET_LOOKUPS = 5;
const AKT_UDENOM = "uakt";
/** Mainnet froze its first wallets on this day; before it the chain only tracked them. */
const FIRST_FROZEN_DAY = "2026-12-09";
/** Mainnet block of the akash v2.4.0 upgrade, before which no wallet could freeze itself. */
const FIRST_FREEZE_HEIGHT = 29_880_227;

type WalletHoldings = Pick<FrozenWalletsOfDay, "liquidUakt" | "stakedUakt" | "unbondingUakt">;
type Coin = { denom: string; amount: string };
type ChainHeight = { height: number };

@singleton()
export class FrozenWalletSnapshotService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    private readonly holdHttpService: HoldHttpService,
    private readonly cosmosHttpService: CosmosHttpService,
    private readonly frozenWalletDayRepository: FrozenWalletDayRepository,
    private readonly ownerFreezeRepository: OwnerFreezeRepository,
    private readonly dayRepository: DayRepository,
    private readonly blockRepository: BlockRepository,
    private readonly coreConfig: CoreConfigService,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: FrozenWalletSnapshotService.name });
  }

  /** Each run replaces the figures of the current UTC day, so a day ends up holding its last snapshot. */
  async takeSnapshot({ dryRun = false }: { dryRun?: boolean } = {}): Promise<FrozenWalletsOfDay> {
    const date = toDateString(new Date());
    const height = await this.blockRepository.getLatestProcessedHeight();
    const snapshot = await this.#readSnapshot(date, { height });

    if (!dryRun) await this.frozenWalletDayRepository.upsert(snapshot);
    this.#logger.info({ event: "FROZEN_WALLETS_SNAPSHOT_TAKEN", ...snapshot, height, dryRun });

    return snapshot;
  }

  /** Reads each completed day at its last block, which only a node that still keeps that block's state can answer. */
  async backfill({ from = new Date(FIRST_FROZEN_DAY), to, dryRun = false }: { from?: Date; to?: Date; dryRun?: boolean } = {}): Promise<{ dayCount: number }> {
    const days = await this.dayRepository.findCompletedDaysBetween(from, to);

    for (const day of days) {
      const snapshot = await this.#readSnapshot(toDateString(day.date), { height: day.lastBlockHeight });

      if (!dryRun) await this.frozenWalletDayRepository.upsert(snapshot);
      this.#logger.info({ event: "FROZEN_WALLETS_SNAPSHOT_BACKFILLED", ...snapshot, height: day.lastBlockHeight, dryRun });
    }

    return { dayCount: days.length };
  }

  /** Every figure comes from one block the indexer has processed, so the chain state and the indexed freezes agree. */
  async #readSnapshot(date: string, at: ChainHeight): Promise<FrozenWalletsOfDay> {
    const [wallets, heldBalances, ownerFrozenWalletCount] = await Promise.all([
      this.holdHttpService.getFrozenWallets(at),
      this.holdHttpService.getHeldBalances(at),
      this.ownerFreezeRepository.countBetweenHeights({ firstHeight: FIRST_FREEZE_HEIGHT, lastHeight: at.height })
    ]);

    const frozenWallets = new Set(wallets);
    const heldForFrozenWallets = heldBalances.filter(balance => frozenWallets.has(balance.address));

    return {
      network: this.coreConfig.get("NETWORK"),
      date,
      walletCount: wallets.length,
      ownerFrozenWalletCount,
      ...(await this.#sumWalletHoldings(wallets, at)),
      heldUakt: sumBy(heldForFrozenWallets, balance => sumUakt(balance.coins))
    };
  }

  async #sumWalletHoldings(wallets: string[], at: ChainHeight): Promise<WalletHoldings> {
    const total: WalletHoldings = { liquidUakt: 0, stakedUakt: 0, unbondingUakt: 0 };

    for (const addresses of chunk(wallets, MAX_CONCURRENT_WALLET_LOOKUPS)) {
      const holdings = await Promise.all(addresses.map(address => this.#findWalletHoldings(address, at)));

      for (const walletHoldings of holdings) {
        total.liquidUakt += walletHoldings.liquidUakt;
        total.stakedUakt += walletHoldings.stakedUakt;
        total.unbondingUakt += walletHoldings.unbondingUakt;
      }
    }

    return total;
  }

  async #findWalletHoldings(address: string, at: ChainHeight): Promise<WalletHoldings> {
    const [balances, delegations, unbondings] = await Promise.all([
      this.cosmosHttpService.getBankBalancesByAddress(address, at),
      this.cosmosHttpService.getStakingDelegationsByAddress(address, at),
      this.cosmosHttpService.getStakingUnbondingDelegationsByAddress(address, at)
    ]);

    return {
      liquidUakt: sumUakt(balances.balances),
      stakedUakt: sumUakt(delegations.delegation_responses.map(delegation => delegation.balance)),
      unbondingUakt: sumBy(
        unbondings.unbonding_responses.flatMap(unbonding => unbonding.entries),
        entry => Number(entry.balance)
      )
    };
  }
}

function toDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function sumUakt(coins: Coin[]): number {
  return sumBy(
    coins.filter(coin => coin.denom === AKT_UDENOM),
    coin => Number(coin.amount)
  );
}
