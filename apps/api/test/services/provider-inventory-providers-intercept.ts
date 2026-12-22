import nock from "nock";
import { container } from "tsyringe";

import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import type { ProviderState, ProviderUptimeDetail } from "@src/provider/services/provider-inventory-state-http/provider-inventory-state-http.service";

/** Answers like provider inventory for the providers it was given, and keeps the paths it was asked for. */
export function interceptProviderInventoryProviders(input: { states?: ProviderState[]; uptimes?: ProviderUptimeDetail[] }) {
  const requests: string[] = [];
  const states = input.states ?? [];
  const uptimes = input.uptimes ?? [];
  const inventory = nock(providerInventoryUrl()).persist();

  inventory
    .get("/v1/providers")
    .query(true)
    .reply(uri => {
      const url = recordRequest(requests, uri);
      const owners = url.searchParams.get("owners")?.split(",");
      return [200, { data: owners ? states.filter(state => owners.includes(state.owner)) : states }];
    });
  inventory.get(/^\/v1\/providers\/[^/]+\/inventory$/).reply(uri => {
    const state = states.find(({ owner }) => owner === ownerOf(recordRequest(requests, uri)));
    return state ? [200, state] : [404, { message: "Provider not found" }];
  });
  inventory.get("/v1/provider-uptime").reply(uri => {
    recordRequest(requests, uri);
    return [200, { providers: uptimes.map(({ timeline: _timeline, ...uptime }) => uptime) }];
  });
  inventory.get(/^\/v1\/providers\/[^/]+\/uptime$/).reply(uri => {
    const uptime = uptimes.find(({ owner }) => owner === ownerOf(recordRequest(requests, uri)));
    return uptime ? [200, uptime] : [404, { message: "Provider not found" }];
  });

  return { requests };
}

export function interceptProviderInventoryProvidersFailure(status = 500) {
  const inventory = nock(providerInventoryUrl()).persist();
  const failure = { message: "provider inventory is down" };
  inventory.get("/v1/providers").query(true).reply(status, failure);
  inventory.get(/^\/v1\/providers\/[^/]+\/(inventory|uptime)$/).reply(status, failure);
  inventory.get("/v1/provider-uptime").reply(status, failure);

  return inventory;
}

function recordRequest(requests: string[], uri: string): URL {
  const url = new URL(uri, providerInventoryUrl());
  requests.push(url.pathname);
  return url;
}

function ownerOf(url: URL): string {
  return decodeURIComponent(url.pathname.split("/")[3]);
}

function providerInventoryUrl() {
  return container.resolve(PROVIDER_CONFIG).PROVIDER_INVENTORY_API_URL;
}
