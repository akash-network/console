import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ProviderStateRepository, ProviderStateRow } from "@src/repositories/provider-state/provider-state.repository";
import { ProviderStateController } from "./provider-state.controller";

describe(ProviderStateController.name, () => {
  describe("listProviderStates", () => {
    it("answers every provider the repository finds for the requested owners", async () => {
      const { controller, repository } = setup({ rows: [createRow({ owner: "akash1a" }), createRow({ owner: "akash1b" })] });

      const response = await controller.listProviderStates({ owners: ["akash1a", "akash1b"] });

      expect(response.data.map(provider => provider.owner)).toEqual(["akash1a", "akash1b"]);
      expect(repository.findProviderStates).toHaveBeenCalledWith({ owners: ["akash1a", "akash1b"] });
    });

    it("serializes timestamps as ISO strings and coordinates as numbers", async () => {
      const { controller } = setup({
        rows: [
          createRow({
            isOnlineSince: new Date("2026-12-01T00:00:00.000Z"),
            lastSeenAt: new Date("2026-12-20T10:00:00.000Z"),
            ipLat: "43.6532",
            ipLon: "-79.3832"
          })
        ]
      });

      const { data } = await controller.listProviderStates({});

      expect(data[0]).toMatchObject({
        isOnlineSince: "2026-12-01T00:00:00.000Z",
        lastSeenAt: "2026-12-20T10:00:00.000Z",
        ipLat: 43.6532,
        ipLon: -79.3832
      });
    });

    it("answers null for missing timestamps and coordinates", async () => {
      const { controller } = setup({ rows: [createRow({ isOnlineSince: null, lastSeenAt: null, ipLat: null, ipLon: null })] });

      const { data } = await controller.listProviderStates({});

      expect(data[0]).toMatchObject({ isOnlineSince: null, lastSeenAt: null, ipLat: null, ipLon: null });
    });

    it("answers null for a stored coordinate that is not a finite number", async () => {
      const { controller } = setup({ rows: [createRow({ ipLat: "NaN", ipLon: "Infinity" })] });

      const { data } = await controller.listProviderStates({});

      expect(data[0]).toMatchObject({ ipLat: null, ipLon: null });
    });

    it("summarizes the stored cluster into stats, counts and nodes", async () => {
      const { controller } = setup({
        rows: [
          createRow({
            cluster: {
              leaseCount: 3,
              deploymentCount: 2,
              nodes: [
                {
                  name: "node-1",
                  cpu: { allocatable: 4000, allocated: 1000 },
                  memory: { allocatable: 0, allocated: 0 },
                  ephemeralStorage: { allocatable: 0, allocated: 0 },
                  gpu: { quantity: { allocatable: 0, allocated: 0 }, info: [] },
                  storageClasses: [],
                  cpus: []
                }
              ]
            }
          })
        ]
      });

      const { data } = await controller.listProviderStates({});

      expect(data[0]).toMatchObject({ leaseCount: 3, deploymentCount: 2, stats: { cpu: { active: 0, pending: 0, available: 3000 } } });
      expect(data[0].nodes.map(node => node.name)).toEqual(["node-1"]);
      expect(data[0]).not.toHaveProperty("cluster");
    });
  });

  describe("getProviderState", () => {
    it("answers the state of the requested provider", async () => {
      const { controller, repository } = setup({ rows: [createRow({ owner: "akash1known", hostUri: "https://known:8443", akashVersion: "0.6.4" })] });

      const state = await controller.getProviderState("akash1known");

      expect(state).toMatchObject({ owner: "akash1known", hostUri: "https://known:8443", akashVersion: "0.6.4" });
      expect(repository.findProviderStates).toHaveBeenCalledWith({ owners: ["akash1known"] });
    });

    it("answers 404 for a provider the inventory does not know", async () => {
      const { controller } = setup({ rows: [] });

      await expect(controller.getProviderState("akash1unknown")).rejects.toMatchObject({
        status: 404,
        message: "Provider akash1unknown is not in the inventory"
      });
    });
  });

  function setup(input: { rows: ProviderStateRow[] }) {
    const repository = mock<ProviderStateRepository>();
    repository.findProviderStates.mockResolvedValue(input.rows);
    const controller = new ProviderStateController(repository);
    return { controller, repository };
  }

  function createRow(overrides: Partial<ProviderStateRow>): ProviderStateRow {
    return {
      owner: "akash1provider",
      hostUri: "https://provider:8443",
      isOnline: true,
      isOnlineSince: null,
      lastSeenAt: null,
      akashVersion: null,
      cosmosSdkVersion: null,
      ip: null,
      ipRegion: null,
      ipRegionCode: null,
      ipCountry: null,
      ipCountryCode: null,
      ipLat: null,
      ipLon: null,
      cluster: {},
      ...overrides
    };
  }
});
