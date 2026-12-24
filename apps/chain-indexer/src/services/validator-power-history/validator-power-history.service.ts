import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import { inject, singleton } from "tsyringe";

import { Blocks, ValidatorPowerDays, Validators } from "@src/db/schema";
import type { NetworkPowerHistory, ValidatorPowerHistory } from "@src/http-schemas/validator-power-history.schema";
import { addDays, listShownDays, toUtcDay } from "@src/lib/shown-days/shown-days";
import type { ChainDatabase } from "@src/providers/db.provider";
import { CHAIN_DB } from "@src/providers/db.provider";
import type { PowerDay } from "@src/services/validator-power-history/power-days";
import { toNetworkPoint, toPowerDays, toValidatorPoint } from "@src/services/validator-power-history/power-days";

/** Voting power over time. A day's row exists only where a power changed, so each period also reads the last row of every validator before it. */
@singleton()
export class ValidatorPowerHistoryService {
  readonly #db: ChainDatabase;

  constructor(@inject(CHAIN_DB) db: ChainDatabase) {
    this.#db = db;
  }

  /** Null when no validator has that address. */
  async getByOperatorAddress(operatorAddress: string, days: number): Promise<ValidatorPowerHistory | null> {
    const [validator] = await this.#db.select({ hexAddress: Validators.hexAddress }).from(Validators).where(eq(Validators.operatorAddress, operatorAddress));
    if (!validator) return null;

    const { startsOn, powerDays } = await this.#read(days);
    return { startsOn, points: powerDays.map(day => toValidatorPoint(day, validator.hexAddress ?? "")) };
  }

  async listNetwork(days: number): Promise<NetworkPowerHistory> {
    const { startsOn, powerDays } = await this.#read(days);
    return { startsOn, points: powerDays.map(toNetworkPoint) };
  }

  async #read(days: number): Promise<{ startsOn: string | null; powerDays: PowerDay[] }> {
    const [[start], [latestBlock]] = await Promise.all([
      this.#db.select({ day: sql<string | null>`min(${ValidatorPowerDays.day})::text` }).from(ValidatorPowerDays),
      this.#db.select({ datetime: Blocks.datetime }).from(Blocks).orderBy(desc(Blocks.height)).limit(1)
    ]);
    if (!start?.day || !latestBlock) return { startsOn: null, powerDays: [] };

    const last = toUtcDay(latestBlock.datetime);
    const requested = addDays(last, 1 - days);
    const first = requested > start.day ? requested : start.day;
    const columns = { hexAddress: ValidatorPowerDays.hexAddress, day: ValidatorPowerDays.day, power: ValidatorPowerDays.power };
    const [before, within] = await Promise.all([
      this.#db
        .selectDistinctOn([ValidatorPowerDays.hexAddress], columns)
        .from(ValidatorPowerDays)
        .where(lte(ValidatorPowerDays.day, first))
        .orderBy(asc(ValidatorPowerDays.hexAddress), desc(ValidatorPowerDays.day)),
      this.#db
        .select(columns)
        .from(ValidatorPowerDays)
        .where(and(gt(ValidatorPowerDays.day, first), lte(ValidatorPowerDays.day, last)))
        .orderBy(asc(ValidatorPowerDays.day))
    ]);

    return { startsOn: start.day, powerDays: toPowerDays([...before, ...within], listShownDays(first, last)) };
  }
}
