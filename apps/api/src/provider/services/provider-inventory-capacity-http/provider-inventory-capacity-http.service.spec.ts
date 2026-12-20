import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderConfig } from "@src/provider/providers/config.provider";
import { ProviderInventoryCapacityHttpService } from "./provider-inventory-capacity-http.service";

import { createInventoryGpuNode, createInventoryNetworkCapacity } from "@test/seeders/provider-inventory-capacity.seeder";

const INVENTORY_URL = "http://provider-inventory:3092";

describe(ProviderInventoryCapacityHttpService.name, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("findNetworkCapacity", () => {
    it("returns the network capacity provider inventory reports within the grace period it was given", async () => {
      const capacity = createInventoryNetworkCapacity();
      const { service, fetchMock } = setup({ body: capacity });

      expect(await service.findNetworkCapacity({ graceMinutes: 180 })).toEqual(capacity);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/network-capacity?graceMinutes=180`), {
        signal: expect.any(AbortSignal)
      });
    });

    it("rejects when provider inventory answers with an error status", async () => {
      const { service } = setup({ body: { message: "boom" }, status: 503 });

      await expect(service.findNetworkCapacity({ graceMinutes: 0 })).rejects.toThrow("Provider inventory returned 503 for /v1/network-capacity?graceMinutes=0");
    });

    it("rejects a body that does not match the network capacity contract", async () => {
      const { service } = setup({ body: { activeProviderCount: 1, nodeCount: 2 } });

      await expect(service.findNetworkCapacity({ graceMinutes: 0 })).rejects.toThrow();
    });

    it("gives up after the configured timeout", async () => {
      const { service, fetchMock } = setup({ body: createInventoryNetworkCapacity(), timeoutMs: 1234 });
      const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

      await service.findNetworkCapacity({ graceMinutes: 0 });

      expect(timeoutSpy).toHaveBeenCalledWith(1234);
      expect(fetchMock).toHaveBeenCalledWith(expect.any(URL), { signal: timeoutSpy.mock.results[0].value });
    });
  });

  describe("findGpuNodes", () => {
    it("returns every gpu node within the grace period without an auditor filter when none is given", async () => {
      const nodes = [createInventoryGpuNode(), createInventoryGpuNode({ gpus: [] })];
      const { service, fetchMock } = setup({ body: { data: nodes } });

      expect(await service.findGpuNodes({ graceMinutes: 180 })).toEqual(nodes);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/gpu-nodes?graceMinutes=180`), expect.anything());
    });

    it("asks only for providers audited by one of the given auditors", async () => {
      const { service, fetchMock } = setup({ body: { data: [] } });

      await service.findGpuNodes({ signedByAnyOf: ["akash1auditor", "akash1other"], graceMinutes: 0 });

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        new URL(`${INVENTORY_URL}/v1/gpu-nodes?signedBy=akash1auditor%2Cakash1other&graceMinutes=0`),
        expect.anything()
      );
    });

    it("leaves out the auditor filter when the auditor list is empty", async () => {
      const { service, fetchMock } = setup({ body: { data: [] } });

      await service.findGpuNodes({ signedByAnyOf: [], graceMinutes: 0 });

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(new URL(`${INVENTORY_URL}/v1/gpu-nodes?graceMinutes=0`), expect.anything());
    });

    it("rejects when provider inventory answers with an error status", async () => {
      const { service } = setup({ body: { message: "boom" }, status: 500 });

      await expect(service.findGpuNodes({ signedByAnyOf: ["akash1auditor"], graceMinutes: 180 })).rejects.toThrow(
        "Provider inventory returned 500 for /v1/gpu-nodes?signedBy=akash1auditor&graceMinutes=180"
      );
    });

    it("rejects a body that does not match the gpu nodes contract", async () => {
      const { service } = setup({ body: { data: [{ owner: "akash1owner", gpuAllocatable: "eight" }] } });

      await expect(service.findGpuNodes({ graceMinutes: 0 })).rejects.toThrow();
    });
  });

  function setup(input: { body: unknown; status?: number; timeoutMs?: number }) {
    const config: ProviderConfig = {
      PROVIDER_UPTIME_GRACE_PERIOD_MINUTES: 180,
      PROVIDER_INVENTORY_API_URL: INVENTORY_URL,
      PROVIDER_INVENTORY_REQUEST_TIMEOUT_MS: input.timeoutMs ?? 10_000
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(input.body), { status: input.status ?? 200 }));

    return { service: new ProviderInventoryCapacityHttpService(config), fetchMock };
  }
});
