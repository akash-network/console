import createError from "http-errors";

import type { ListGpuPriceHistoryQuery } from "@src/http-schemas/gpu-prices.schema";
import { DEFAULT_GPU_PRICE_HISTORY_DAYS, MAX_GPU_PRICE_HISTORY_DAYS } from "@src/http-schemas/gpu-prices.schema";

export interface GpuPriceHistoryWindow {
  model: string;
  from: string;
  to: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function resolveGpuPriceHistoryWindow({ model, from, to }: ListGpuPriceHistoryQuery, now: Date): GpuPriceHistoryWindow {
  const end = to ?? toDate(now.getTime());
  const start = from ?? toDate(Date.parse(end) - (DEFAULT_GPU_PRICE_HISTORY_DAYS - 1) * DAY_MS);

  if (start > end) {
    throw createError(400, "`from` must not be after `to`");
  }
  if ((Date.parse(end) - Date.parse(start)) / DAY_MS + 1 > MAX_GPU_PRICE_HISTORY_DAYS) {
    throw createError(400, `The window spans at most ${MAX_GPU_PRICE_HISTORY_DAYS} days`);
  }
  return { model, from: start, to: end };
}

function toDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}
