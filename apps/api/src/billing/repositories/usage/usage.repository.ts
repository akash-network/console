import { createOtelLogger } from "@akashnetwork/logging/otel";
import { QueryTypes, Sequelize } from "sequelize";
import { inject, singleton } from "tsyringe";

import { type UserWalletOutput, UserWalletRepository } from "@src/billing/repositories/user-wallet/user-wallet.repository";
import { UserWalletSeedMoveRepository } from "@src/billing/repositories/user-wallet-seed-move/user-wallet-seed-move.repository";
import { TxManagerService } from "@src/billing/services/tx-manager/tx-manager.service";
import { CHAIN_DB } from "@src/chain/providers/sequelize.provider";

export const WALLET_MIGRATION_DATE = new Date("2025-11-24");

export interface BillingUsageRawResult {
  date: string;
  activeDeployments: number;
  dailyAktSpent: number;
  totalAktSpent: number;
  dailyUsdcSpent: number;
  totalUsdcSpent: number;
  dailyActSpent: number;
  totalActSpent: number;
  dailyUsdSpent: number;
  totalUsdSpent: number;
}

@singleton()
export class UsageRepository {
  private readonly logger = createOtelLogger({ context: UsageRepository.name });
  readonly #chainDb: Sequelize;

  constructor(
    @inject(CHAIN_DB) chainDb: Sequelize,
    private readonly userWalletRepository: UserWalletRepository,
    private readonly userWalletSeedMoveRepository: UserWalletSeedMoveRepository,
    private readonly txManagerService: TxManagerService
  ) {
    this.#chainDb = chainDb;
  }

  async getHistory(addresses: string[], startDate: string, endDate: string) {
    const query = `/* billing-usage:history */
      WITH date_range AS (
        SELECT generate_series(
          :startDate::date,
          :endDate::date,
          '1 day'::interval
        )::date as date
      ),
      current_block AS (
        SELECT MAX(height) as height
        FROM block
      ),
      daily_leases AS (
        SELECT
          d.date,
          l.owner,
          l.denom,
          l.price,
          l."createdHeight",
          CASE
            WHEN l.id IS NULL THEN 0
            ELSE LEAST(d."lastBlockHeightYet", COALESCE(l."closedHeight", l."predictedClosedHeight")) -
                 GREATEST(d."firstBlockHeight", l."createdHeight")
            END as blocks_in_day,
          d."aktPrice"
        FROM date_range dr
               LEFT JOIN day d ON dr.date = d.date
               LEFT JOIN lease l ON
          l.owner IN (:addresses) AND
          l."createdHeight" < COALESCE(d."lastBlockHeightYet", 999999999) AND
          COALESCE(l."closedHeight", l."predictedClosedHeight") > COALESCE(d."firstBlockHeight", 0)
      ),
      daily_costs AS (
        SELECT
          date,
          ROUND(CAST(SUM(CASE
            WHEN denom = 'uakt'
            THEN blocks_in_day * price / 1000000.0
            ELSE 0
            END) as numeric), 2) as daily_akt_spent,
          ROUND(CAST(SUM(CASE
            WHEN denom IN ('uusdc', 'uact')
            THEN blocks_in_day * price / 1000000.0
            ELSE 0
            END) as numeric), 2) as daily_act_spent,
          ROUND(CAST(SUM(CASE
            WHEN denom = 'uakt'
            THEN blocks_in_day * price * COALESCE("aktPrice", 0) / 1000000.0
            WHEN denom IN ('uusdc', 'uact')
            THEN blocks_in_day * price / 1000000.0
            ELSE 0
            END) as numeric), 2) as daily_usd_spent
        FROM daily_leases
        GROUP BY date
      )
      SELECT
        dr.date::DATE AS "date",
        COUNT(dl.owner) AS "activeDeployments",
        COALESCE(dc.daily_akt_spent, 0) as "dailyAktSpent",
        COALESCE(SUM(dc.daily_akt_spent) OVER (ORDER BY dr.date), 0) as "totalAktSpent",
        COALESCE(dc.daily_act_spent, 0) as "dailyUsdcSpent",
        COALESCE(SUM(dc.daily_act_spent) OVER (ORDER BY dr.date), 0) as "totalUsdcSpent",
        COALESCE(dc.daily_act_spent, 0) as "dailyActSpent",
        COALESCE(SUM(dc.daily_act_spent) OVER (ORDER BY dr.date), 0) as "totalActSpent",
        COALESCE(dc.daily_usd_spent, 0) as "dailyUsdSpent",
        COALESCE(SUM(dc.daily_usd_spent) OVER (ORDER BY dr.date), 0) as "totalUsdSpent"
      FROM date_range dr
             LEFT JOIN daily_leases dl ON dl.date = dr.date
             LEFT JOIN daily_costs dc ON dc.date = dr.date
      GROUP BY
        dr.date,
        dc.daily_akt_spent,
        dc.daily_act_spent,
        dc.daily_usd_spent
      ORDER BY dr.date ASC;
    `;

    const results = await this.#chainDb.query<BillingUsageRawResult>(query, {
      type: QueryTypes.SELECT,
      replacements: { addresses, startDate, endDate }
    });

    return results.map(row => ({
      date: row.date,
      activeDeployments: row.activeDeployments,
      dailyAktSpent: parseFloat(String(row.dailyAktSpent)),
      totalAktSpent: parseFloat(String(row.totalAktSpent)),
      dailyUsdcSpent: parseFloat(String(row.dailyUsdcSpent)),
      totalUsdcSpent: parseFloat(String(row.totalUsdcSpent)),
      dailyActSpent: parseFloat(String(row.dailyActSpent)),
      totalActSpent: parseFloat(String(row.totalActSpent)),
      dailyUsdSpent: parseFloat(String(row.dailyUsdSpent)),
      totalUsdSpent: parseFloat(String(row.totalUsdSpent))
    }));
  }

  /** The addresses a wallet left for another seed tell which addresses are one customer, so they are only included for a caller allowed to know that. */
  async resolveAddresses(address: string, { includesAddressesLeft }: { includesAddressesLeft: boolean }): Promise<string[]> {
    const userWallet = await this.userWalletRepository.findOneByAddress(address);

    if (!userWallet) {
      return [address];
    }

    const [addressesLeft, addressBeforeMigration] = await Promise.all([
      includesAddressesLeft ? this.userWalletSeedMoveRepository.findAddressesLeftBy({ id: userWallet.id, address }) : [],
      this.#findAddressBeforeMigration(userWallet)
    ]);

    return [...new Set([address, ...addressesLeft, ...addressBeforeMigration])];
  }

  async #findAddressBeforeMigration(userWallet: Pick<UserWalletOutput, "id" | "address" | "createdAt">): Promise<string[]> {
    if (!userWallet.createdAt || userWallet.createdAt >= WALLET_MIGRATION_DATE) {
      return [];
    }

    try {
      return [await this.txManagerService.getDerivedWalletAddress(userWallet.id, { walletVersion: "v1" })];
    } catch (error) {
      this.logger.error({ event: "FAILED_TO_DERIVE_OLD_WALLET_ADDRESS", address: userWallet.address, walletId: userWallet.id, error });
      return [];
    }
  }
}
