import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OnlineClusterRow, ProviderStateRepository } from "@src/repositories/provider-state/provider-state.repository";
import { NetworkCapacityController } from "./network-capacity.controller";

describe(NetworkCapacityController.name, () => {
  it("sums the clusters of every provider found within the requested grace", async () => {
    const { controller, repository } = setup({
      providers: [
        { owner: "akash1a", hostUri: "https://a:8443", cluster: { reservations: { active: reserved(1000n), pending: reserved(0n) } } },
        { owner: "akash1b", hostUri: "https://b:8443", cluster: { reservations: { active: reserved(500n), pending: reserved(250n) } } }
      ]
    });

    const capacity = await controller.getNetworkCapacity({ graceMinutes: 30 });

    expect(capacity.activeProviderCount).toBe(2);
    expect(capacity.resources.cpu).toEqual({ active: 1500, pending: 250, available: 0, total: 1750 });
    expect(repository.findCurrentClustersByHost).toHaveBeenCalledWith({ graceMinutes: 30 });
  });

  function setup(input: { providers: OnlineClusterRow[] }) {
    const repository = mock<ProviderStateRepository>();
    repository.findCurrentClustersByHost.mockResolvedValue(input.providers);
    const controller = new NetworkCapacityController(repository);
    return { controller, repository };
  }

  function reserved(cpuMillicores: bigint) {
    return { cpuMillicores, memory: 0n, gpu: 0n, ephemeralStorage: 0n, persistentStorage: 0n };
  }
});
