import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { DENOM_MAPPING } from "@src/akash/denom";
import {
  Accounts,
  Bids,
  DailyPrices,
  DeploymentGroupResources,
  DeploymentGroups,
  Deployments,
  GpuDailyPrices,
  GpuPriceFoldedDays,
  Leases,
  Messages,
  MessageTypes,
  NetworkRollups
} from "@src/db/schema";
import type { ChainTransaction } from "@src/providers/db.provider";

/** console-api's 6 s average block, so the index quotes the same hourly price its gpu pricing does for the same bid. */
export const BLOCKS_PER_HOUR = 600;

/** console-api counts the pricing bot's bids only on this order, whose tiny cpu leaves the whole price to the gpu. */
export const PRICING_BOT_CPU_UNITS = 100;

const STABLE_DENOMS = [...DENOM_MAPPING].filter(([, base]) => base === "uusdc" || base === "uact").map(([denom]) => denom);

/** The bid messages that carry the provider's resource offer, whose gpu attribute names the card it bid with. */
const OFFER_BID_MESSAGE_TYPES = ["/akash.market.v1beta4.MsgCreateBid", "/akash.market.v1beta5.MsgCreateBid"];

const GPU_SPEC_PATTERN = "^[^/]+(/ram/[^/]+)?(/interface/[^/]+)?$";

export interface FoldWindow {
  firstDate: string;
  lastDate: string;
}

export interface FoldOptions {
  pricingBotAddress: string;
}

export interface FoldResult {
  days: number;
  rows: number;
}

/** Replaces the prices of every rolled-up day in the window and records each of those days with the AKT close it used. */
export async function foldGpuPrices(tx: ChainTransaction, window: FoldWindow, options: FoldOptions): Promise<FoldResult> {
  await tx.execute(sql`DELETE FROM ${GpuDailyPrices} WHERE ${GpuDailyPrices.date} BETWEEN ${window.firstDate} AND ${window.lastDate}`);
  const inserted = await tx.execute(sql`
    WITH ${windowDays(window)}, ${observations(options)}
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

/** A lease is keyed by the bid it accepted, so both kinds carry the bid whose message holds the provider's offer. */
function observations({ pricingBotAddress }: FoldOptions): SQL {
  return sql`window_heights AS (
    SELECT min(from_height) AS from_height, max(to_height) AS to_height FROM window_days
  ),
  orders AS (
    SELECT window_days.date, 'bid'::akash.gpu_price_kind AS kind, ${DeploymentGroups.id} AS group_id, ${Bids.deploymentId} AS deployment_id,
           ${Bids.gseq} AS gseq, ${Bids.oseq} AS oseq, ${Bids.bseq} AS bseq, ${Bids.providerAccountId} AS provider_account_id,
           ${Bids.createdHeight} AS bid_height, ${Bids.price} AS price, ${Bids.denom} AS denom, window_days.akt_price
    FROM window_heights
    INNER JOIN ${Bids} ON ${Bids.createdHeight} BETWEEN window_heights.from_height AND window_heights.to_height
    INNER JOIN window_days ON ${Bids.createdHeight} BETWEEN window_days.from_height AND window_days.to_height
    INNER JOIN ${DeploymentGroups} ON ${DeploymentGroups.deploymentId} = ${Bids.deploymentId} AND ${DeploymentGroups.gseq} = ${Bids.gseq}
    UNION ALL
    SELECT window_days.date, 'lease'::akash.gpu_price_kind, ${Leases.deploymentGroupId}, ${Leases.deploymentId},
           ${Leases.gseq}, ${Leases.oseq}, ${Leases.bseq}, ${Leases.providerAccountId},
           accepted_bid.created_height, ${Leases.price}, ${Leases.denom}, window_days.akt_price
    FROM window_heights
    INNER JOIN ${Leases} ON ${Leases.createdHeight} BETWEEN window_heights.from_height AND window_heights.to_height
    INNER JOIN window_days ON ${Leases.createdHeight} BETWEEN window_days.from_height AND window_days.to_height
    LEFT JOIN ${Bids} accepted_bid
      ON accepted_bid.deployment_id = ${Leases.deploymentId} AND accepted_bid.gseq = ${Leases.gseq} AND accepted_bid.oseq = ${Leases.oseq}
     AND accepted_bid.bseq = ${Leases.bseq} AND accepted_bid.provider_account_id = ${Leases.providerAccountId}
  ),
  observations AS (
    SELECT orders.date, orders.kind, gpu.vendor || '/' || gpu.model || COALESCE('/ram/' || gpu.ram, '') || COALESCE('/interface/' || gpu.interface, '') AS gpu,
           gpu.vendor, gpu.model, gpu.ram, gpu.interface, requested.gpu_units,
           (orders.price * ${usdPerDenomUnit()} * ${BLOCKS_PER_HOUR} / 1000000 / requested.gpu_units)::double precision AS usd_per_gpu_hour
    FROM orders
    INNER JOIN ${Deployments} ON ${Deployments.id} = orders.deployment_id
    INNER JOIN ${Accounts} owner ON owner.id = ${Deployments.ownerAccountId}
    CROSS JOIN LATERAL (${requestedGpu()}) requested
    LEFT JOIN LATERAL (${offeredGpu()}) offered ON true
    CROSS JOIN LATERAL (${chosenGpu()}) gpu
    WHERE gpu.model IS NOT NULL
      AND (owner.address <> ${pricingBotAddress} OR (orders.kind = 'bid' AND requested.cpu_units = ${PRICING_BOT_CPU_UNITS}))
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

/**
 * The gpus an order's group requests (units times count) and its cpu, with the single `vendor` and `model[/ram/<ram>][/interface/<interface>]`
 * its `vendor/<v>/model/<m>` attributes ask for in every gpu resource; no spec when it asks for several, any model, or an unparsed one.
 */
function requestedGpu(): SQL {
  const gpuResource = sql`${DeploymentGroupResources.gpuUnits} > 0`;
  const asksForOneModel = sql`count(DISTINCT lower(${DeploymentGroupResources.gpuVendor}) || '/' || lower(${DeploymentGroupResources.gpuModel})) FILTER (WHERE ${gpuResource}) = 1
    AND bool_and(
      ${DeploymentGroupResources.gpuVendor} IS NOT NULL AND ${DeploymentGroupResources.gpuVendor} !~ '/'
      AND COALESCE(${DeploymentGroupResources.gpuModel} ~ ${GPU_SPEC_PATTERN}, false)
    ) FILTER (WHERE ${gpuResource})`;

  return sql`
    SELECT CASE WHEN ${asksForOneModel} THEN lower(min(${DeploymentGroupResources.gpuVendor}) FILTER (WHERE ${gpuResource})) END AS vendor,
           CASE WHEN ${asksForOneModel} THEN min(${DeploymentGroupResources.gpuModel}) FILTER (WHERE ${gpuResource}) END AS spec,
           sum(${DeploymentGroupResources.gpuUnits} * ${DeploymentGroupResources.count}) FILTER (WHERE ${gpuResource}) AS gpu_units,
           sum(${DeploymentGroupResources.cpuUnits}) AS cpu_units
    FROM ${DeploymentGroupResources}
    WHERE ${DeploymentGroupResources.deploymentGroupId} = orders.group_id
    HAVING sum(${DeploymentGroupResources.gpuUnits} * ${DeploymentGroupResources.count}) FILTER (WHERE ${gpuResource}) > 0
  `;
}

/** The one gpu the order's bid offered across its gpu resources, from the `vendor/<v>/model/<spec>` attribute of its `MsgCreateBid` resource offer. */
function offeredGpu(): SQL {
  const bidId = (field: string) => sql`COALESCE(${Messages.body} -> 'id' ->> ${field}, ${Messages.body} -> 'order' ->> ${field})`;
  const bidDseq = sql`COALESCE(${Messages.body} -> 'id' -> 'dseq', ${Messages.body} -> 'order' -> 'dseq')`;
  const attributeKey = sql`attribute ->> 'key'`;
  const offeredVendor = sql`substring(${attributeKey} FROM '^vendor/([^/]+)/model/')`;
  const offeredSpec = sql`substring(${attributeKey} FROM '^vendor/[^/]+/model/(.+)$')`;
  const offersOneGpu = sql`count(DISTINCT lower(${attributeKey})) = 1 AND bool_and(COALESCE(${offeredSpec} ~ ${GPU_SPEC_PATTERN}, false))`;

  return sql`
    SELECT CASE WHEN ${offersOneGpu} THEN lower(min(${offeredVendor})) END AS vendor,
           CASE WHEN ${offersOneGpu} THEN min(${offeredSpec}) END AS spec
    FROM ${Messages}
    CROSS JOIN LATERAL jsonb_array_elements(${jsonArray(sql`${Messages.body} -> 'resourcesOffer'`)}) resource_offer(offer)
    CROSS JOIN LATERAL jsonb_array_elements(${jsonArray(sql`offer -> 'resources' -> 'gpu' -> 'attributes'`)}) gpu_attribute(attribute)
    WHERE ${Messages.height} = orders.bid_height
      AND ${Messages.typeId} IN (SELECT ${MessageTypes.id} FROM ${MessageTypes} WHERE ${MessageTypes.type} IN (${sql.join(
        OFFER_BID_MESSAGE_TYPES.map(type => sql`${type}`),
        sql`, `
      )}))
      AND COALESCE(${Messages.body} -> 'id' ->> 'provider', ${Messages.body} ->> 'provider') = (SELECT ${Accounts.address} FROM ${Accounts} WHERE ${Accounts.id} = orders.provider_account_id)
      AND ${bidId("owner")} = owner.address
      AND ${decimalOfStoredUint64(bidDseq)} = ${Deployments.dseq}::text
      AND ${bidId("gseq")} = orders.gseq::text
      AND ${bidId("oseq")} = orders.oseq::text
      AND COALESCE(${Messages.body} -> 'id' ->> 'bseq', '0') = orders.bseq::text
      AND ${isPositiveResourceValue(sql`offer -> 'resources' -> 'gpu' -> 'units' ->> 'val'`)}
      AND ${attributeKey} LIKE 'vendor/%' AND attribute ->> 'value' = 'true'
  `;
}

/** The legacy v1beta4 codec stores a uint64 as a protobufjs `Long` (`{low, high, unsigned}`, `low` signed), where v1beta5 stores its decimal string. */
function decimalOfStoredUint64(value: SQL): SQL {
  return sql`CASE WHEN jsonb_typeof(${value}) = 'object'
    THEN ((COALESCE((${value} ->> 'high')::bigint, 0) << 32) | (COALESCE((${value} ->> 'low')::bigint, 0) & 4294967295))::text
    ELSE ${value} #>> '{}' END`;
}

/** Prefers the gpu the bid offered over the request, since an order asking for any model, or any memory of one, does not say which card it got. */
function chosenGpu(): SQL {
  const offered = sql`offered.spec IS NOT NULL`;
  const vendor = sql`CASE WHEN ${offered} THEN offered.vendor ELSE requested.vendor END`;
  const spec = sql`CASE WHEN ${offered} THEN offered.spec ELSE requested.spec END`;

  return sql`
    SELECT ${vendor} AS vendor, lower(substring(${spec} FROM '^[^/]+')) AS model, substring(${spec} FROM '/ram/([^/]+)') AS ram,
           lower(substring(${spec} FROM '/interface/([^/]+)')) AS interface
  `;
}

function jsonArray(value: SQL): SQL {
  return sql`CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END`;
}

/** A resource value is stored as its digit string, or as the base64 of those digits for the legacy proto package that decoded it to bytes. */
function isPositiveResourceValue(value: SQL): SQL {
  return sql`COALESCE(CASE
    WHEN ${value} ~ '^[0-9]+$' THEN ${value}
    WHEN ${value} ~ '^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$' THEN encode(decode(${value}, 'base64'), 'escape')
  END ~ '^[0-9]*[1-9][0-9]*$', false)`;
}
