import nock from "nock";
import { container } from "tsyringe";

import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import type { GpuDailyStats, ProviderDailyStats } from "@src/provider/services/provider-inventory-history-http/provider-inventory-history-http.service";

export interface DailyStatsRequest {
  path: string;
  query: Record<string, string>;
}

/** Answers like provider inventory: only the days inside each requested window, and the requests it received for inspection. */
export function interceptProviderInventoryDailyStats(input: { providerDays?: ProviderDailyStats[]; gpuRows?: GpuDailyStats[] }) {
  const requests: DailyStatsRequest[] = [];
  const inventory = nock(providerInventoryUrl()).persist();

  inventory
    .get("/v1/provider-daily-stats")
    .query(true)
    .reply(uri => {
      const query = recordRequest(requests, uri);
      return [200, { data: (input.providerDays ?? []).filter(day => day.date >= query.from && day.date <= query.to) }];
    });
  inventory
    .get("/v1/gpu-daily-stats")
    .query(true)
    .reply(uri => {
      const query = recordRequest(requests, uri);
      return [200, { data: (input.gpuRows ?? []).filter(row => row.date >= query.from && row.date <= query.to) }];
    });

  return { requests };
}

export function interceptProviderInventoryFailure(status = 500) {
  const inventory = nock(providerInventoryUrl()).persist();
  inventory.get("/v1/provider-daily-stats").query(true).reply(status, { message: "provider inventory is down" });
  inventory.get("/v1/gpu-daily-stats").query(true).reply(status, { message: "provider inventory is down" });

  return inventory;
}

function recordRequest(requests: DailyStatsRequest[], uri: string): Record<string, string> {
  const url = new URL(uri, providerInventoryUrl());
  const query = Object.fromEntries(url.searchParams);
  requests.push({ path: url.pathname, query });
  return query;
}

function providerInventoryUrl() {
  return container.resolve(PROVIDER_CONFIG).PROVIDER_INVENTORY_API_URL;
}
