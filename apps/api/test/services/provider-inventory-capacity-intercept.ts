import nock from "nock";
import { container } from "tsyringe";

import { PROVIDER_CONFIG } from "@src/provider/providers/config.provider";
import type {
  InventoryGpuNode,
  InventoryNetworkCapacity
} from "@src/provider/services/provider-inventory-capacity-http/provider-inventory-capacity-http.service";

export interface CapacityRequest {
  path: string;
  query: Record<string, string>;
}

/** Answers like provider inventory's current-state routes and records the requests it received for inspection. */
export function interceptProviderInventoryCapacity(input: { networkCapacity?: InventoryNetworkCapacity; gpuNodes?: InventoryGpuNode[] }) {
  const requests: CapacityRequest[] = [];
  const inventory = nock(providerInventoryUrl()).persist();

  inventory
    .get("/v1/network-capacity")
    .query(true)
    .reply(uri => {
      recordRequest(requests, uri);
      return [200, input.networkCapacity];
    });
  inventory
    .get("/v1/gpu-nodes")
    .query(true)
    .reply(uri => {
      recordRequest(requests, uri);
      return [200, { data: input.gpuNodes ?? [] }];
    });

  return { requests };
}

export function interceptProviderInventoryCapacityFailure(status = 500) {
  const requests: CapacityRequest[] = [];
  const inventory = nock(providerInventoryUrl()).persist();
  const failure = (uri: string): [number, unknown] => {
    recordRequest(requests, uri);
    return [status, { message: "provider inventory is down" }];
  };

  inventory.get("/v1/network-capacity").query(true).reply(failure);
  inventory.get("/v1/gpu-nodes").query(true).reply(failure);

  return { requests };
}

function recordRequest(requests: CapacityRequest[], uri: string) {
  const url = new URL(uri, providerInventoryUrl());
  requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
}

function providerInventoryUrl() {
  return container.resolve(PROVIDER_CONFIG).PROVIDER_INVENTORY_API_URL;
}
