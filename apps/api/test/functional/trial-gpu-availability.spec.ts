import { Provider, ProviderAttributeSignature } from "@akashnetwork/database/dbSchemas/akash";
import { faker } from "@faker-js/faker";
import nock from "nock";
import { container } from "tsyringe";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BillingConfigService } from "@src/billing/services/billing-config/billing-config.service";
import { FeatureFlags } from "@src/core/services/feature-flags/feature-flags";
import { FeatureFlagsService } from "@src/core/services/feature-flags/feature-flags.service";
import type { TrialGpuAvailability } from "@src/gpu/http-schemas/gpu.schema";
import { GPU_CONFIG } from "@src/gpu/providers/config.provider";
import { app, initDb } from "@src/rest-app";

import {
  createAkashAddress,
  createProvider,
  createProviderSeed,
  createProviderSnapshot,
  createProviderSnapshotNode,
  createProviderSnapshotNodeGpu
} from "@test/seeders";
import { createInventoryGpuDevice, createInventoryGpuNode } from "@test/seeders/provider-inventory-capacity.seeder";
import { interceptProviderInventoryCapacity, interceptProviderInventoryCapacityFailure } from "@test/services/provider-inventory-capacity-intercept";

describe("Trial GPU availability API", () => {
  let isDbInitialized = false;

  describe("GET /v1/trial-gpu-availability", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      nock.cleanAll();
    });

    it("returns the free units of each trial-allowed gpu model on audited providers only", async () => {
      await setup();

      const response = await app.request("/v1/trial-gpu-availability");

      expect(response.status).toBe(200);
      expect((await response.json()) as { data: TrialGpuAvailability[] }).toEqual({
        data: [
          { vendor: "nvidia", model: "v100", freeUnits: 5 },
          { vendor: "nvidia", model: "p4", freeUnits: 2 }
        ]
      });
    });

    it("returns no gpu while GPUs are turned off for the trial", async () => {
      await setup({ isTrialGpuDisabled: true });

      const response = await app.request("/v1/trial-gpu-availability");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: [] });
    });

    it("keeps counting the chain database's gpus while the provider inventory flag is off", async () => {
      await setup();
      const { requests } = interceptProviderInventoryCapacity({ gpuNodes: [createInventoryGpuNode()] });

      const response = await app.request("/v1/trial-gpu-availability");

      expect(await response.json()).toEqual({
        data: [
          { vendor: "nvidia", model: "v100", freeUnits: 5 },
          { vendor: "nvidia", model: "p4", freeUnits: 2 }
        ]
      });
      expect(requests).toEqual([]);
    });

    it("counts the free units of provider inventory's audited gpu nodes while the flag is on", async () => {
      await setup({ isProviderInventoryGpusEnabled: true });
      const { requests } = interceptProviderInventoryCapacity({
        gpuNodes: [
          createInventoryGpuNode({ gpuAllocatable: 8, gpuAllocated: 2, gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "a10" })] }),
          createInventoryGpuNode({ gpuAllocatable: 2, gpuAllocated: 3, gpus: [createInventoryGpuDevice({ vendor: "nvidia", name: "a10" })] }),
          createInventoryGpuNode({ gpuAllocatable: 1, gpuAllocated: 0, gpus: [createInventoryGpuDevice({ vendor: "NVIDIA", name: "T4" })] })
        ]
      });

      const response = await app.request("/v1/trial-gpu-availability");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: [
          { vendor: "nvidia", model: "a10", freeUnits: 6 },
          { vendor: "nvidia", model: "t4", freeUnits: 1 }
        ]
      });
      expect(requests).toEqual([
        {
          path: "/v1/gpu-nodes",
          query: {
            signedBy: container.resolve(BillingConfigService).get("MANAGED_WALLET_LEASE_ALLOWED_AUDITORS").join(","),
            graceMinutes: String(container.resolve(GPU_CONFIG).PROVIDER_UPTIME_GRACE_PERIOD_MINUTES)
          }
        }
      ]);
    });

    it("falls back to the chain database when provider inventory fails while the flag is on", async () => {
      await setup({ isProviderInventoryGpusEnabled: true });
      const { requests } = interceptProviderInventoryCapacityFailure();

      const response = await app.request("/v1/trial-gpu-availability");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: [
          { vendor: "nvidia", model: "v100", freeUnits: 5 },
          { vendor: "nvidia", model: "p4", freeUnits: 2 }
        ]
      });
      expect(requests).toHaveLength(1);
    });

    it("lets clients and the cdn cache the answer for a minute", async () => {
      await setup();

      const response = await app.request("/v1/trial-gpu-availability");

      expect(response.headers.get("Cache-Control")).toContain("max-age=60");
    });
  });

  async function setup(input: { isTrialGpuDisabled?: boolean; isProviderInventoryGpusEnabled?: boolean } = {}) {
    vi.spyOn(container.resolve(FeatureFlagsService), "isEnabled").mockImplementation(flag => {
      if (flag === FeatureFlags.TRIAL_GPU_DISABLED) return !!input.isTrialGpuDisabled;
      if (flag === FeatureFlags.PROVIDER_INVENTORY_GPUS) return !!input.isProviderInventoryGpusEnabled;
      return true;
    });

    if (isDbInitialized) return;

    await initDb();

    const auditedProviders = await Promise.all([createProvider({ isOnline: true }), createProvider({ isOnline: true })]);
    const unauditedProvider = await Provider.create(createProviderSeed({ isOnline: true }));
    await ProviderAttributeSignature.create({ provider: unauditedProvider.owner, auditor: createAkashAddress(), key: "region", value: "us-west" });

    await seedGpuNodes(auditedProviders[0], [
      { name: "v100", allocatable: 4, allocated: 1 },
      { name: "h100", allocatable: 8, allocated: 0 },
      { name: "t4", allocatable: 1, allocated: 1 }
    ]);
    await seedGpuNodes(auditedProviders[1], [
      { name: "v100", allocatable: 2, allocated: 0 },
      { name: "p4", allocatable: 2, allocated: 0 }
    ]);
    await seedGpuNodes(unauditedProvider, [
      { name: "v100", allocatable: 8, allocated: 0 },
      { name: "a10", allocatable: 4, allocated: 0 }
    ]);

    isDbInitialized = true;
  }

  async function seedGpuNodes(provider: Provider, gpus: { name: string; allocatable: number; allocated: number }[]) {
    const snapshot = await createProviderSnapshot({ owner: provider.owner, checkDate: new Date(), isOnline: true });
    await provider.update({ lastSuccessfulSnapshotId: snapshot.id });

    for (const gpu of gpus) {
      const node = await createProviderSnapshotNode({
        snapshotId: snapshot.id,
        name: faker.string.alphanumeric(8),
        gpuAllocatable: gpu.allocatable,
        gpuAllocated: gpu.allocated
      });
      await createProviderSnapshotNodeGpu({
        snapshotNodeId: node.id,
        vendor: "nvidia",
        name: gpu.name,
        modelId: faker.string.alpha(10),
        interface: "pcie",
        memorySize: 16384
      });
    }
  }
});
