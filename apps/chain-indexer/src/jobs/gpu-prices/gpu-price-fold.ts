import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { DENOM_MAPPING } from "@src/akash/denom";
import { Bids, DailyPrices, DeploymentGroupResources, DeploymentGroups, GpuDailyPrices, GpuPriceFoldedDays, Leases, NetworkRollups } from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

/** console-api's 6 s average block, so the index quotes the same hourly price its gpu pricing does for the same bid. */
export const BLOCKS_PER_HOUR = 600;

const STABLE_DENOMS = [...DENOM_MAPPING].filter(([, base]) => base === "uusdc" || base === "uact").map(([denom]) => denom);

const GPU_MODEL_PATTERN = "^[^/]+(/ram/[^/]+)?(/interface/[^/]+)?$";

export interface FoldWindow {
  firstDate: string;
  lastDate: string;
}

export interface FoldResult {
  days: number;
  rows: number;
}

/** Replaces the prices of every rolled-up day in the window and records each of those days with the AKT close it used. */
export async function foldGpuPrices(tx: ChainTransaction, window: FoldWindow): Promise<FoldResult> {
  await tx.execute(sql`DELETE FROM ${GpuDailyPrices} WHERE ${GpuDailyPrices.date} BETWEEN ${window.firstDate} AND ${window.lastDate}`);
  const inserted = await tx.execute(sql`
    WITH ${windowDays(window)}, ${observations()}
    INSERT INTO ${GpuDailyPrices} (gpu, date, kind, vendor, model, ram, interface, count, gpu_units, min, p25, median, p75, max, weighted_average)
    SELECT gpu, date, kind, vendor, model, ram, interface, count(*)::integer, sum(gpu_units)::bigint,
           min(usd_per_gpu_hour), percentile_cont(0.25) WITHIN GROUP (ORDER BY usd_per_gpu_hour),
           percentile_cont(0.5) WITHIN GROUP (ORDER BY usd_per_gpu_hour), percentile_cont(0.75) WITHIN GROUP (ORDER BY usd_per_gpu_hour),
           max(usd_per_gpu_hour), sum(usd_per_gpu_hour * gpu_units) / sum(gpu_units)
    FROM observations
    WHERE usd_per_gpu_hour IS NOT NULL
    GROUP BY gpu, date, kind, vendor, model, ram, interface
  `);
  const folded = await tx.execute(sql`
    WITH ${windowDays(window)}
    INSERT INTO ${GpuPriceFoldedDays} (date, akt_price_used)
    SELECT date, akt_price FROM window_days
    ON CONFLICT (date) DO UPDATE SET akt_price_used = EXCLUDED.akt_price_used
  `);
  return { days: folded.count, rows: inserted.count };
}

/** Each rolled-up day of the window as the heights it closed, from the block after the previous day's close. */
function windowDays({ firstDate, lastDate }: FoldWindow): SQL {
  return sql`window_days AS (
    SELECT ${NetworkRollups.date} AS date, ${NetworkRollups.closeHeight} AS to_height,
           COALESCE(
             lag(${NetworkRollups.closeHeight}) OVER (ORDER BY ${NetworkRollups.date}),
             (SELECT max(previous.close_height) FROM ${NetworkRollups} previous WHERE previous.date < ${firstDate}),
             0
           ) + 1 AS from_height,
           (SELECT ${DailyPrices.price} FROM ${DailyPrices} WHERE ${DailyPrices.denom} = 'uakt' AND ${DailyPrices.date} = ${NetworkRollups.date}) AS akt_price
    FROM ${NetworkRollups}
    WHERE ${NetworkRollups.date} BETWEEN ${firstDate} AND ${lastDate}
  )`;
}

function observations(): SQL {
  return sql`window_heights AS (
    SELECT min(from_height) AS from_height, max(to_height) AS to_height FROM window_days
  ),
  orders AS (
    SELECT window_days.date, 'bid'::akash.gpu_price_kind AS kind, ${DeploymentGroups.id} AS group_id, ${Bids.price} AS price, ${Bids.denom} AS denom, window_days.akt_price
    FROM window_heights
    INNER JOIN ${Bids} ON ${Bids.createdHeight} BETWEEN window_heights.from_height AND window_heights.to_height
    INNER JOIN window_days ON ${Bids.createdHeight} BETWEEN window_days.from_height AND window_days.to_height
    INNER JOIN ${DeploymentGroups} ON ${DeploymentGroups.deploymentId} = ${Bids.deploymentId} AND ${DeploymentGroups.gseq} = ${Bids.gseq}
    UNION ALL
    SELECT window_days.date, 'lease'::akash.gpu_price_kind, ${Leases.deploymentGroupId}, ${Leases.price}, ${Leases.denom}, window_days.akt_price
    FROM window_heights
    INNER JOIN ${Leases} ON ${Leases.createdHeight} BETWEEN window_heights.from_height AND window_heights.to_height
    INNER JOIN window_days ON ${Leases.createdHeight} BETWEEN window_days.from_height AND window_days.to_height
  ),
  observations AS (
    SELECT orders.date, orders.kind, gpu.gpu, gpu.vendor, gpu.model, gpu.ram, gpu.interface, gpu.gpu_units,
           (orders.price * ${usdPerDenomUnit()} * ${BLOCKS_PER_HOUR} / 1000000 / gpu.gpu_units)::double precision AS usd_per_gpu_hour
    FROM orders
    CROSS JOIN LATERAL (${requestedGpu()}) gpu
  )`;
}

function usdPerDenomUnit(): SQL {
  return sql`(CASE
    WHEN orders.denom IN (${sql.join(
      STABLE_DENOMS.map(denom => sql`${denom}`),
      sql`, `
    )}) THEN 1
    WHEN orders.denom = 'uakt' THEN orders.akt_price
  END)`;
}

/** The single gpu model an order's group requests in every gpu resource, from the `model[/ram/<ram>][/interface/<interface>]` its `vendor/<v>/model/<m>` attribute carried; none when it requests several, any model, or an unparsed one. */
function requestedGpu(): SQL {
  const model = sql`lower(substring(min(${DeploymentGroupResources.gpuModel}) FROM '^[^/]+'))`;
  const ram = sql`substring(min(${DeploymentGroupResources.gpuModel}) FROM '/ram/([^/]+)')`;
  const gpuInterface = sql`lower(substring(min(${DeploymentGroupResources.gpuModel}) FROM '/interface/([^/]+)'))`;
  const vendor = sql`lower(min(${DeploymentGroupResources.gpuVendor}))`;

  return sql`
    SELECT ${vendor} || '/' || ${model} || COALESCE('/ram/' || ${ram}, '') || COALESCE('/interface/' || ${gpuInterface}, '') AS gpu,
           ${vendor} AS vendor, ${model} AS model, ${ram} AS ram, ${gpuInterface} AS interface,
           sum(${DeploymentGroupResources.gpuUnits} * ${DeploymentGroupResources.count}) AS gpu_units
    FROM ${DeploymentGroupResources}
    WHERE ${DeploymentGroupResources.deploymentGroupId} = orders.group_id AND ${DeploymentGroupResources.gpuUnits} > 0
    HAVING count(DISTINCT lower(${DeploymentGroupResources.gpuVendor}) || '/' || lower(${DeploymentGroupResources.gpuModel})) = 1
       AND bool_and(${DeploymentGroupResources.gpuVendor} IS NOT NULL AND COALESCE(${DeploymentGroupResources.gpuModel} ~ ${GPU_MODEL_PATTERN}, false))
       AND sum(${DeploymentGroupResources.gpuUnits} * ${DeploymentGroupResources.count}) > 0
  `;
}
