import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { container } from "tsyringe";

import { CoreConfigService } from "@src/core/services/core-config/core-config.service";
import { FrozenWalletDayRepository } from "@src/dashboard/repositories/frozen-wallet-day/frozen-wallet-day.repository";
import { app, initDb } from "@src/rest-app";

describe("Frozen wallets dashboard data", () => {
  beforeAll(async () => {
    await initDb();

    const network = container.resolve(CoreConfigService).get("NETWORK");
    const frozenWalletDayRepository = container.resolve(FrozenWalletDayRepository);
    await frozenWalletDayRepository.upsert({
      network,
      date: "2026-12-08",
      walletCount: 5749,
      ownerFrozenWalletCount: 0,
      liquidUakt: 1,
      stakedUakt: 2,
      unbondingUakt: 3,
      heldUakt: 4
    });
    await frozenWalletDayRepository.upsert({
      network,
      date: "2026-12-09",
      walletCount: 5749,
      ownerFrozenWalletCount: 0,
      liquidUakt: 38_000_000,
      stakedUakt: 200_000,
      unbondingUakt: 2_139_000_000_000,
      heldUakt: 343_000_000_000
    });
    await frozenWalletDayRepository.upsert({
      network,
      date: "2026-12-10",
      walletCount: 5750,
      ownerFrozenWalletCount: 1,
      liquidUakt: 38_608_409,
      stakedUakt: 201_756,
      unbondingUakt: 2_298_789_584_648,
      heldUakt: 343_559_069_305
    });
    await frozenWalletDayRepository.upsert({
      network: "other-network",
      date: "2026-12-11",
      walletCount: 1,
      ownerFrozenWalletCount: 1,
      liquidUakt: 1,
      stakedUakt: 1,
      unbondingUakt: 1,
      heldUakt: 1
    });
  });

  afterAll(async () => {
    await container.dispose();
  });

  describe("GET /v1/frozen-wallets/dashboard-data", () => {
    it("returns the network's latest frozen wallet figures and those of the day before, without signing in", async () => {
      const response = await app.request("/v1/frozen-wallets/dashboard-data");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        now: {
          date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          walletCount: 5750,
          ownerFrozenWalletCount: 1,
          upgradeFrozenWalletCount: 5749,
          totalUakt: 2_642_387_464_118,
          liquidUakt: 38_608_409,
          stakedUakt: 201_756,
          unbondingUakt: 2_298_789_584_648,
          heldUakt: 343_559_069_305
        },
        compare: {
          date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
          walletCount: 5749,
          ownerFrozenWalletCount: 0,
          upgradeFrozenWalletCount: 5749,
          totalUakt: 2_482_038_200_000,
          liquidUakt: 38_000_000,
          stakedUakt: 200_000,
          unbondingUakt: 2_139_000_000_000,
          heldUakt: 343_000_000_000
        }
      });
    });
  });
});
