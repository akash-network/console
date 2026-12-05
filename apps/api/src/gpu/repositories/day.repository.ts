import { AkashBlock as Block } from "@akashnetwork/database/dbSchemas/akash";
import { Day } from "@akashnetwork/database/dbSchemas/base";
import { type FindOptions, Op } from "sequelize";
import { singleton } from "tsyringe";

export interface CompletedDay {
  date: Date;
  firstBlockHeight: number;
  lastBlockHeight: number;
  aktPrice: number | null;
}

/** A day gets its last block once the chain moves on to the next day, and its leases are only final once the indexer has processed that block. */
const COMPLETED_DAY_QUERY = {
  attributes: ["date", "firstBlockHeight", "lastBlockHeight", "aktPrice"],
  include: [{ model: Block, as: "lastBlock", attributes: [], required: true, where: { isProcessed: true } }]
} satisfies FindOptions<Day>;

@singleton()
export class DayRepository {
  async getDaysAfter(date: Date): Promise<Day[]> {
    return await Day.findAll({ where: { date: { [Op.gte]: date } }, raw: true });
  }

  async getLatestAktPrice(): Promise<number | null> {
    const day = await Day.findOne({
      where: { aktPrice: { [Op.ne]: null } },
      order: [["date", "DESC"]],
      attributes: ["aktPrice"],
      raw: true
    });

    return day?.aktPrice ?? null;
  }

  async findCompletedDaysAfter(date: Date, limit: number): Promise<CompletedDay[]> {
    const days = await Day.findAll({ ...COMPLETED_DAY_QUERY, where: { date: { [Op.gt]: date } }, order: [["date", "ASC"]], limit });

    return days.map(toCompletedDay);
  }

  async findCompletedDaysBetween(from: Date, to?: Date): Promise<CompletedDay[]> {
    const days = await Day.findAll({
      ...COMPLETED_DAY_QUERY,
      where: { date: to ? { [Op.between]: [from, to] } : { [Op.gte]: from } },
      order: [["date", "ASC"]]
    });

    return days.map(toCompletedDay);
  }

  async findLatestCompletedDay(): Promise<CompletedDay | undefined> {
    const day = await Day.findOne({ ...COMPLETED_DAY_QUERY, order: [["date", "DESC"]] });

    return day ? toCompletedDay(day) : undefined;
  }
}

function toCompletedDay(day: Day): CompletedDay {
  return { date: day.date, firstBlockHeight: day.firstBlockHeight, lastBlockHeight: day.lastBlockHeight as number, aktPrice: day.aktPrice ?? null };
}
