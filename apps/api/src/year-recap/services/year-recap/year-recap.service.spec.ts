import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { GpuFormattingService } from "@src/gpu/services/gpu-formatting/gpu-formatting.service";
import type { RecapLease } from "@src/year-recap/lib/year-recap-summary/year-recap-summary";
import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import type { YearRecapActivityRepository } from "@src/year-recap/repositories/year-recap-activity/year-recap-activity.repository";
import type { YearRecapAudienceRepository } from "@src/year-recap/repositories/year-recap-audience/year-recap-audience.repository";
import { YearRecapService } from "./year-recap.service";

const WINDOW = yearRecapWindow(2026);
const RANGE = { fromHeight: 100, toHeight: 200 };

describe(YearRecapService.name, () => {
  describe("findBuilders", () => {
    it("returns the wallets that deployed in the window with their count and standing, the most active first", async () => {
      const { service, audienceRepository, activityRepository } = setup();
      audienceRepository.findBuilderWallets.mockResolvedValue([
        { userId: "quiet", address: "akash1quiet" },
        { userId: "idle", address: "akash1idle" },
        { userId: "busy", address: "akash1busy" }
      ]);
      activityRepository.countDeploymentsPerOwner.mockResolvedValue([
        { owner: "akash1quiet", deployments: 2 },
        { owner: "akash1busy", deployments: 40 }
      ]);

      const builders = await service.findBuilders(WINDOW);

      expect(builders).toEqual([
        { userId: "busy", address: "akash1busy", deployments: 40, topPercent: 50 },
        { userId: "quiet", address: "akash1quiet", deployments: 2, topPercent: 100 }
      ]);
      expect(activityRepository.findHeightRange).toHaveBeenCalledWith(WINDOW);
      expect(activityRepository.countDeploymentsPerOwner).toHaveBeenCalledWith(["akash1quiet", "akash1idle", "akash1busy"], RANGE);
    });

    it("counts the chain in batches of 5,000 owners", async () => {
      const { service, audienceRepository, activityRepository } = setup();
      const wallets = Array.from({ length: 5_001 }, (_, index) => ({ userId: `user-${index}`, address: `akash1${index}` }));
      audienceRepository.findBuilderWallets.mockResolvedValue(wallets);
      activityRepository.countDeploymentsPerOwner.mockImplementation(async owners => owners.map(owner => ({ owner, deployments: 1 })));

      const builders = await service.findBuilders(WINDOW);

      expect(activityRepository.countDeploymentsPerOwner.mock.calls.map(([owners]) => owners.length)).toEqual([5_000, 1]);
      expect(activityRepository.countDeploymentsPerOwner.mock.calls[1][0]).toEqual(["akash15000"]);
      expect(builders).toHaveLength(5_001);
    });

    it("finds nobody when the chain has no block in the window", async () => {
      const { service, audienceRepository, activityRepository } = setup();
      activityRepository.findHeightRange.mockResolvedValue(undefined);

      await expect(service.findBuilders(WINDOW)).resolves.toEqual([]);
      expect(audienceRepository.findBuilderWallets).not.toHaveBeenCalled();
    });
  });

  describe("viewFor", () => {
    it("builds the recap from the wallet's chain activity, the account and the standing it is given", async () => {
      const { activityRepository, view } = setup();
      activityRepository.countDeploymentsPerDay.mockResolvedValue([
        { date: "2026-03-01", deployments: 2 },
        { date: "2026-03-02", deployments: 1 },
        { date: "2026-10-09", deployments: 4 }
      ]);
      activityRepository.countBids.mockResolvedValue(9);
      activityRepository.findLeases.mockResolvedValue([lease({ gpuUnits: 1, gpuModels: ["rtx4090"] })]);

      const recap = await view({ user: { username: "alex", createdAt: new Date("2025-03-02T00:00:00Z") }, standing: { builders: 20845, topPercent: 12 } });

      expect(recap).toMatchObject({
        year: 2026,
        greeting: "Hi alex, here's your year.",
        deployments: "7",
        topPercent: 15,
        busiestMonth: "October, 4 deployments",
        stats: [
          { value: "3", label: "Days you deployed" },
          { value: "24", unit: "h", label: "Compute hours" },
          { value: "9", label: "Bids from providers" },
          { value: "Mar 2025", label: "Member since" }
        ],
        gpus: { models: ["RTX 4090"], gpuHours: "24" },
        builders: "20,845"
      });
      expect(activityRepository.countDeploymentsPerDay).toHaveBeenCalledWith("akash1owner", RANGE);
      expect(activityRepository.countBids).toHaveBeenCalledWith("akash1owner", RANGE);
      expect(activityRepository.findLeases).toHaveBeenCalledWith("akash1owner", RANGE);
    });

    it("shows raw gpu names that format alike once", async () => {
      const { activityRepository, view } = setup();
      activityRepository.findLeases.mockResolvedValue([lease({ gpuUnits: 1, gpuModels: ["h100", "H100", "a100"] })]);

      const recap = await view();

      expect(recap?.gpus?.models.sort()).toEqual(["A100", "H100"]);
    });

    it("names a gpu by its model alone when the request also asked for memory or an interface", async () => {
      const { activityRepository, view } = setup();
      activityRepository.findLeases.mockResolvedValue([lease({ gpuUnits: 1, gpuModels: ["h100/ram/80Gi", "h100", "a100/interface/sxm", "rtx4090"] })]);

      const recap = await view();

      expect(recap?.gpus?.models.sort()).toEqual(["A100", "H100", "RTX 4090"]);
    });

    it("builds a recap without cards for a builder who never leased", async () => {
      const { activityRepository, view } = setup();
      activityRepository.findLeases.mockResolvedValue([]);

      const recap = await view();

      expect(recap).toMatchObject({ deployments: "1" });
      expect(recap).not.toHaveProperty("whereItRan");
    });

    it("builds a recap with the biggest deployment for a builder without gpus", async () => {
      const { activityRepository, view } = setup();
      activityRepository.findLeases.mockResolvedValue([lease({ gpuUnits: 0 })]);

      await expect(view()).resolves.toMatchObject({ biggestDeployment: { cpu: "1 vCPU" } });
    });

    it("answers nothing for a wallet that created no deployment in the window", async () => {
      const { activityRepository, view } = setup();
      activityRepository.countDeploymentsPerDay.mockResolvedValue([]);

      await expect(view()).resolves.toBeUndefined();
    });

    it("answers nothing when the chain has no block in the window", async () => {
      const { activityRepository, view } = setup();
      activityRepository.findHeightRange.mockResolvedValue(undefined);

      await expect(view()).resolves.toBeUndefined();
      expect(activityRepository.findLeases).not.toHaveBeenCalled();
    });
  });

  function lease(overrides: Partial<RecapLease> = {}): RecapLease {
    return {
      dseq: "1",
      providerAddress: "akash1provider",
      country: "Germany",
      createdAt: new Date("2026-03-01T00:00:00Z"),
      closedAt: new Date("2026-03-02T00:00:00Z"),
      cpuUnits: 1000,
      gpuUnits: 0,
      memoryBytes: 1024 ** 3,
      storageBytes: 1024 ** 3,
      gpuModels: [],
      ...overrides
    };
  }

  function setup() {
    const audienceRepository = mock<YearRecapAudienceRepository>();
    const activityRepository = mock<YearRecapActivityRepository>();
    activityRepository.findHeightRange.mockResolvedValue(RANGE);
    activityRepository.countDeploymentsPerOwner.mockResolvedValue([]);
    activityRepository.countDeploymentsPerDay.mockResolvedValue([{ date: "2026-03-01", deployments: 1 }]);
    activityRepository.countBids.mockResolvedValue(0);
    activityRepository.findLeases.mockResolvedValue([]);
    const service = new YearRecapService(audienceRepository, activityRepository, new GpuFormattingService());

    function view(input: { user?: { username: string | null; createdAt: Date | null }; standing?: { builders: number; topPercent: number } } = {}) {
      return service.viewFor({
        user: input.user ?? { username: null, createdAt: null },
        address: "akash1owner",
        window: WINDOW,
        standing: input.standing ?? { builders: 10, topPercent: 80 }
      });
    }

    return { service, audienceRepository, activityRepository, view };
  }
});
