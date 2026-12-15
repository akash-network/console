import { z } from "zod";

import { ListAddressTransactionsResponseSchema } from "@src/http-schemas/address-transactions.schema";
import { GetBlockResponseSchema, ListBlocksResponseSchema } from "@src/http-schemas/blocks.schema";
import { GetNetworkStatsResponseSchema } from "@src/http-schemas/network-stats.schema";

const MICRO_UNITS_PER_TOKEN = 1_000_000;

const MIDNIGHT_UTC = "T00:00:00.000Z";

const DATE_LENGTH = "YYYY-MM-DD".length;

export interface NormalizedBlockSummary {
  height: number;
  datetime: string;
  transactionCount: number;
  totalTransactionCount: number;
}

export interface NormalizedTransaction {
  height?: number;
  hash: string;
  isSuccess: boolean;
  messageTypes: string[];
}

export interface NormalizedBlockTransaction extends NormalizedTransaction {
  error: string | null;
}

export interface NormalizedBlock {
  height: number;
  datetime: string;
  hash: string;
  gasUsed: number;
  gasWanted: number;
  transactions: NormalizedBlockTransaction[];
}

export interface NormalizedAddressTransactions {
  transactions: NormalizedTransaction[];
}

export interface V2AddressTransactions extends NormalizedAddressTransactions {
  hashesTheAddressDidNotSign: Set<string>;
}

/** The legacy graphs the dashboard draws from a day's closing totals, under the names the legacy API serves them by. */
export const NETWORK_GRAPH_NAMES = [
  "activeLeaseCount",
  "totalLeaseCount",
  "dailyLeaseCount",
  "activeCPU",
  "activeGPU",
  "activeMemory",
  "activeStorage",
  "dailyUAktSpent",
  "dailyUUsdcSpent",
  "dailyUUsdSpent"
] as const;

export type NetworkGraphName = (typeof NETWORK_GRAPH_NAMES)[number];

export type NetworkDayValues = Record<NetworkGraphName, number>;

const LegacyMessageSchema = z.object({ type: z.string() });

const LegacyTransactionSchema = z.object({ hash: z.string(), isSuccess: z.boolean(), messages: z.array(LegacyMessageSchema) });

const LegacyBlockSummarySchema = z.object({ height: z.number(), datetime: z.string(), transactionCount: z.number(), totalTransactionCount: z.number() });

const LegacyBlockSchema = z.object({
  height: z.number(),
  datetime: z.string(),
  hash: z.string(),
  gasUsed: z.number(),
  gasWanted: z.number(),
  transactions: z.array(LegacyTransactionSchema.extend({ error: z.string().nullish() }))
});

const LegacyAddressTransactionsSchema = z.object({
  results: z.array(LegacyTransactionSchema.extend({ height: z.number() }))
});

const LegacyGraphSchema = z.object({ snapshots: z.array(z.object({ date: z.string(), value: z.number() })) });

export function normalizeLegacyBlockSummaries(body: unknown): Map<number, NormalizedBlockSummary> {
  return byHeight(z.array(LegacyBlockSummarySchema).parse(body));
}

export function normalizeV2BlockSummaries(body: unknown): Map<number, NormalizedBlockSummary> {
  return byHeight(ListBlocksResponseSchema.shape.data.parse(body));
}

export function normalizeLegacyBlock(body: unknown): NormalizedBlock {
  const block = LegacyBlockSchema.parse(body);
  return {
    height: block.height,
    datetime: block.datetime,
    hash: block.hash,
    gasUsed: block.gasUsed,
    gasWanted: block.gasWanted,
    transactions: block.transactions.map(tx => ({
      hash: tx.hash,
      isSuccess: tx.isSuccess,
      error: tx.error ?? null,
      messageTypes: sortedMessageTypes(tx.messages)
    }))
  };
}

export function normalizeV2Block(body: unknown): NormalizedBlock {
  const block = GetBlockResponseSchema.shape.data.parse(body);
  return {
    height: block.height,
    datetime: block.datetime,
    hash: block.hash,
    gasUsed: block.transactions.reduce((sum, tx) => sum + tx.gasUsed, 0),
    gasWanted: block.transactions.reduce((sum, tx) => sum + tx.gasWanted, 0),
    transactions: block.transactions.map(tx => ({
      hash: tx.hash,
      isSuccess: tx.code === 0,
      error: tx.error,
      messageTypes: sortedMessageTypes(tx.messages)
    }))
  };
}

/** The legacy API loads a transaction's messages in no particular order, so both sides compare them sorted. */
function sortedMessageTypes(messages: { type: string }[]): string[] {
  return messages.map(message => message.type).sort();
}

export function normalizeLegacyAddressTransactions(body: unknown): NormalizedAddressTransactions {
  const page = LegacyAddressTransactionsSchema.parse(body);
  return {
    transactions: page.results.map(tx => ({
      height: tx.height,
      hash: tx.hash,
      isSuccess: tx.isSuccess,
      messageTypes: sortedMessageTypes(tx.messages)
    }))
  };
}

export function normalizeV2AddressTransactions(body: unknown): V2AddressTransactions {
  const page = ListAddressTransactionsResponseSchema.shape.data.parse(body);
  return {
    transactions: page.transactions.map(tx => ({
      height: tx.height,
      hash: tx.hash,
      isSuccess: tx.code === 0,
      messageTypes: sortedMessageTypes(tx.messages)
    })),
    hashesTheAddressDidNotSign: new Set(page.transactions.filter(tx => !tx.roles.includes("signer")).map(tx => tx.hash))
  };
}

/** The legacy API appends the open day to a graph under the time of its newest block, so only a snapshot stamped at midnight is a closed day. */
export function normalizeLegacyGraph(body: unknown): Map<string, number> {
  const { snapshots } = LegacyGraphSchema.parse(body);
  return new Map(snapshots.filter(snapshot => snapshot.date.endsWith(MIDNIGHT_UTC)).map(snapshot => [snapshot.date.slice(0, DATE_LENGTH), snapshot.value]));
}

export function normalizeV2NetworkDays(body: unknown): Map<string, NetworkDayValues> {
  const stats = GetNetworkStatsResponseSchema.shape.data.parse(body);
  return new Map(
    stats.daily.map(day => {
      const stablecoinSpent = Number(day.dailySpent.uusdc) + Number(day.dailySpent.uact);
      return [
        day.date,
        {
          activeLeaseCount: day.activeLeaseCount,
          totalLeaseCount: day.totalLeaseCount,
          dailyLeaseCount: day.dailyLeaseCount,
          activeCPU: day.active.cpuUnits,
          activeGPU: day.active.gpuUnits,
          activeMemory: day.active.memoryBytes,
          activeStorage: day.active.ephemeralStorageBytes + day.active.persistentStorageBytes,
          dailyUAktSpent: Number(day.dailySpent.uakt),
          dailyUUsdcSpent: stablecoinSpent,
          dailyUUsdSpent: day.dailyUsdSpent === null ? stablecoinSpent : Number(day.dailyUsdSpent) * MICRO_UNITS_PER_TOKEN
        }
      ];
    })
  );
}

function byHeight(summaries: NormalizedBlockSummary[]): Map<number, NormalizedBlockSummary> {
  return new Map(
    summaries.map(summary => [
      summary.height,
      {
        height: summary.height,
        datetime: summary.datetime,
        transactionCount: summary.transactionCount,
        totalTransactionCount: summary.totalTransactionCount
      }
    ])
  );
}
