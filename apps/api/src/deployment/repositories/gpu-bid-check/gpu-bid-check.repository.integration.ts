import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { inArray } from "drizzle-orm";
import { container } from "tsyringe";

import type { ApiPgDatabase } from "@src/core";
import { POSTGRES_DB, resolveTable } from "@src/core";
import { type GpuBidCheckInsert, GpuBidCheckRepository } from "./gpu-bid-check.repository";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

const CUTOFF = new Date("2026-10-17T12:00:00Z");

const LAST_BID_CUTOFF = new Date("2026-09-19T12:00:00Z");

describe(GpuBidCheckRepository.name, () => {
  describe("insertMany", () => {
    it("stores every check", async () => {
      const { repository, aCheck, findChecks } = setup();
      const missed = aCheck({ screened: true, bid: false });
      const bid = aCheck({ screened: false, bid: true });

      await repository.insertMany([missed, bid]);

      expect(await findChecks([missed.provider, bid.provider])).toEqual(
        expect.arrayContaining([expect.objectContaining(missed), expect.objectContaining(bid)])
      );
    });

    it("stores nothing for no check", async () => {
      const { repository } = setup();

      await expect(repository.insertMany([])).resolves.toBeUndefined();
    });
  });

  describe("deleteCheckedBefore", () => {
    it("deletes the checks made before the cutoff and keeps the rest", async () => {
      const { repository, aCheck, findChecks } = setup();
      const old = aCheck({ checkedAt: new Date("2026-09-18T23:59:59Z") });
      const atCutoff = aCheck({ checkedAt: new Date("2026-09-19T00:00:00Z") });
      const recent = aCheck({ checkedAt: new Date("2026-10-19T00:00:00Z") });
      await repository.insertMany([old, atCutoff, recent]);

      await repository.deleteCheckedBefore(new Date("2026-09-19T00:00:00Z"));

      const remaining = await findChecks([old.provider, atCutoff.provider, recent.provider]);
      expect(remaining.map(({ provider }) => provider).sort()).toEqual([atCutoff.provider, recent.provider].sort());
    });
  });

  describe("findProvidersWithBidsSince", () => {
    it("lists each provider that bid on the model since the cutoff once, whatever the source", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const [botBidder, setupBidder] = [createAkashAddress(), createAkashAddress()];
      await repository.insertMany([
        aCheck({ provider: botBidder, model, source: "pricing-bot", checkedAt: CUTOFF }),
        aCheck({ provider: botBidder, model, source: "pricing-bot", checkedAt: new Date("2026-10-18T00:00:00Z") }),
        aCheck({ provider: setupBidder, model, source: "setup-check", checkedAt: new Date("2026-10-18T00:00:00Z") })
      ]);

      const providers = await repository.findProvidersWithBidsSince({ vendor: "nvidia", model, since: CUTOFF });

      expect(providers.sort()).toEqual([botBidder, setupBidder].sort());
    });

    it("leaves out providers that did not bid, bid before the cutoff or bid on another model", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      await repository.insertMany([
        aCheck({ model, bid: false, checkedAt: new Date("2026-10-18T00:00:00Z") }),
        aCheck({ model, bid: true, checkedAt: new Date("2026-10-17T11:59:59Z") }),
        aCheck({ model: aModel(), bid: true, checkedAt: new Date("2026-10-18T00:00:00Z") }),
        aCheck({ model, vendor: "amd", bid: true, checkedAt: new Date("2026-10-18T00:00:00Z") })
      ]);

      expect(await repository.findProvidersWithBidsSince({ vendor: "nvidia", model, since: CUTOFF })).toEqual([]);
    });

    it("matches the model whatever its case", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([aCheck({ provider, model: model.toUpperCase(), checkedAt: new Date("2026-10-18T00:00:00Z") })]);

      expect(await repository.findProvidersWithBidsSince({ vendor: "NVIDIA", model: model.toLowerCase(), since: CUTOFF })).toEqual([provider]);
    });
  });

  describe("findPricingBotHistory", () => {
    it("counts the model's checks since the cutoff, the ones listing the provider, whether it bid since and its last bid since the last bid cutoff", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aCheck({ provider, model, dseq: "1", bid: true, checkedAt: new Date("2026-10-10T00:00:00Z") }),
        aCheck({ provider, model, dseq: "2", bid: false, checkedAt: new Date("2026-10-18T00:00:00Z") }),
        aCheck({ provider, model, dseq: "3", bid: false, checkedAt: new Date("2026-10-18T06:00:00Z") }),
        aCheck({ provider, model, dseq: "4", bid: false, checkedAt: new Date("2026-10-19T00:00:00Z") }),
        aCheck({ model, dseq: "5", checkedAt: new Date("2026-10-19T06:00:00Z") })
      ]);

      const history = await repository.findPricingBotHistory({
        providers: [provider],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history).toEqual([
        { provider, vendor: "nvidia", model, checks: 4, screenedChecks: 3, bidSinceCutoff: false, lastBidAt: new Date("2026-10-10T00:00:00Z") }
      ]);
    });

    it("tells a bid since the cutoff, even on a check screening did not list the provider for", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([aCheck({ provider, model, dseq: "1", screened: false, bid: true, checkedAt: new Date("2026-10-18T00:00:00Z") })]);

      const [history] = await repository.findPricingBotHistory({
        providers: [provider],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history).toEqual(expect.objectContaining({ checks: 0, screenedChecks: 0, bidSinceCutoff: true, lastBidAt: new Date("2026-10-18T00:00:00Z") }));
    });

    it("reads no last bid for a provider whose last bid came before the last bid cutoff", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const [lateProvider, onTimeProvider] = [createAkashAddress(), createAkashAddress()];
      await repository.insertMany([
        aCheck({ provider: lateProvider, model, bid: true, checkedAt: new Date("2026-09-19T11:59:59Z") }),
        aCheck({ provider: onTimeProvider, model, bid: true, checkedAt: LAST_BID_CUTOFF })
      ]);

      const history = await repository.findPricingBotHistory({
        providers: [lateProvider, onTimeProvider],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ provider: lateProvider, lastBidAt: null }),
          expect.objectContaining({ provider: onTimeProvider, lastBidAt: LAST_BID_CUTOFF })
        ])
      );
    });

    it("counts a check listing the provider once, however many rows it holds for it", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      const check = aCheck({ provider, model, dseq: "1", bid: false, checkedAt: new Date("2026-10-18T00:00:00Z") });
      await repository.insertMany([check, check]);

      const [history] = await repository.findPricingBotHistory({
        providers: [provider],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history).toEqual(expect.objectContaining({ checks: 1, screenedChecks: 1 }));
    });

    it("reads no last bid for a provider that never bid", async () => {
      const { repository, aCheck } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([aCheck({ provider, model, bid: false })]);

      const [history] = await repository.findPricingBotHistory({
        providers: [provider],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history).toEqual(expect.objectContaining({ checks: 1, screenedChecks: 1, bidSinceCutoff: false, lastBidAt: null }));
    });

    it("reads each requested model of each requested provider apart, and nothing else", async () => {
      const { repository, aCheck } = setup();
      const [model, otherModel, unrequestedModel] = [aModel(), aModel(), aModel()];
      const [provider, otherProvider, unrequestedProvider] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      await repository.insertMany([
        aCheck({ provider, model }),
        aCheck({ provider, model: otherModel }),
        aCheck({ provider: otherProvider, model }),
        aCheck({ provider, vendor: "amd", model }),
        aCheck({ provider, model: unrequestedModel }),
        aCheck({ provider: unrequestedProvider, model })
      ]);

      const history = await repository.findPricingBotHistory({
        providers: [provider, otherProvider],
        models: [
          { vendor: "nvidia", model },
          { vendor: "nvidia", model: otherModel }
        ],
        since: CUTOFF,
        lastBidSince: LAST_BID_CUTOFF
      });

      expect(history.map(({ provider, vendor, model }) => ({ provider, vendor, model }))).toEqual(
        expect.arrayContaining([
          { provider, vendor: "nvidia", model },
          { provider, vendor: "nvidia", model: otherModel },
          { provider: otherProvider, vendor: "nvidia", model }
        ])
      );
      expect(history).toHaveLength(3);
    });

    it("reads nothing for no provider or no model", async () => {
      const { repository } = setup();

      expect(
        await repository.findPricingBotHistory({ providers: [], models: [{ vendor: "nvidia", model: "h100" }], since: CUTOFF, lastBidSince: LAST_BID_CUTOFF })
      ).toEqual([]);
      expect(await repository.findPricingBotHistory({ providers: [createAkashAddress()], models: [], since: CUTOFF, lastBidSince: LAST_BID_CUTOFF })).toEqual(
        []
      );
    });
  });

  describe("findUserDeploymentMissesSinceLastBid", () => {
    it("counts the user deployments since the cutoff that listed the provider and drew no bid from it, and the deployers behind them", async () => {
      const { repository, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      const twoGroupMiss = aMiss({ provider, model, dseq: "3", deployer: second });
      await repository.insertMany([
        aMiss({ provider, model, dseq: "1", deployer: first, checkedAt: CUTOFF }),
        aMiss({ provider, model, dseq: "2", deployer: first }),
        twoGroupMiss,
        twoGroupMiss
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

      expect(misses).toEqual([{ provider, vendor: "nvidia", model, missedDeployments: 3, missedDeployers: 2, bidSinceCutoff: false }]);
    });

    it.each(["user-deployment", "pricing-bot", "setup-check"] as const)(
      "counts only the misses recorded after the provider's last bid, on a %s check",
      async source => {
        const { repository, aCheck, aMiss } = setup();
        const model = aModel();
        const provider = createAkashAddress();
        const lastBidAt = new Date("2026-10-18T06:00:00Z");
        await repository.insertMany([
          aMiss({ provider, model, dseq: "1", deployer: createAkashAddress(), checkedAt: new Date("2026-10-18T00:00:00Z") }),
          aCheck({ provider, model, dseq: "2", source, checkedAt: new Date("2026-10-18T03:00:00Z") }),
          aCheck({ provider, model, dseq: "3", source, checkedAt: lastBidAt }),
          aMiss({ provider, model, dseq: "3", deployer: createAkashAddress(), checkedAt: lastBidAt }),
          aMiss({ provider, model, dseq: "4", deployer: createAkashAddress(), checkedAt: new Date("2026-10-18T06:00:01Z") })
        ]);

        const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

        expect(misses).toEqual([{ provider, vendor: "nvidia", model, missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: true }]);
      }
    );

    it("counts the misses that follow a bid from before the cutoff", async () => {
      const { repository, aCheck, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aCheck({ source: "user-deployment", provider, model, dseq: "1", checkedAt: new Date("2026-10-17T11:59:59Z") }),
        aMiss({ provider, model, dseq: "2", deployer: createAkashAddress() })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

      expect(misses).toEqual([expect.objectContaining({ missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: false })]);
    });

    it("counts no miss on a check no user deployed, on a deployment that did not list the provider or on one it bid on", async () => {
      const { repository, aCheck, aMiss } = setup();
      const model = aModel();
      const [silentOnChecks, unlisted, bidder] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      await repository.insertMany([
        aMiss({ provider: silentOnChecks, model, dseq: "1", source: "pricing-bot" }),
        aMiss({ provider: silentOnChecks, model, dseq: "2", source: "setup-check" }),
        aMiss({ provider: unlisted, model, dseq: "3", deployer: createAkashAddress(), screened: false }),
        aCheck({ source: "user-deployment", provider: bidder, model, dseq: "4", deployer: createAkashAddress() })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({
        providers: [silentOnChecks, unlisted, bidder],
        models: [{ vendor: "nvidia", model }],
        since: CUTOFF
      });

      expect(misses).toEqual(
        expect.arrayContaining([
          { provider: silentOnChecks, vendor: "nvidia", model, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: false },
          { provider: unlisted, vendor: "nvidia", model, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: false },
          { provider: bidder, vendor: "nvidia", model, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: true }
        ])
      );
      expect(misses).toHaveLength(3);
    });

    it("counts the deployments of two deployers sharing a dseq apart", async () => {
      const { repository, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      await repository.insertMany([
        aMiss({ provider, model, dseq: "100", deployer: first }),
        aMiss({ provider, model, dseq: "100", deployer: second }),
        aMiss({ provider, model, dseq: "101", deployer: second })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

      expect(misses).toEqual([expect.objectContaining({ missedDeployments: 3, missedDeployers: 2 })]);
    });

    it("matches a requested model written in upper case against the lowercased user deployment checks", async () => {
      const { repository, aCheck, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aCheck({ source: "user-deployment", provider, model, dseq: "1", checkedAt: new Date("2026-10-18T00:00:00Z") }),
        aMiss({ provider, model, dseq: "2", deployer: createAkashAddress() })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({
        providers: [provider],
        models: [{ vendor: "NVIDIA", model: model.toUpperCase() }],
        since: CUTOFF
      });

      expect(misses).toEqual([{ provider, vendor: "nvidia", model, missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: true }]);
    });

    it("counts no miss before a later bid recorded with the model in upper case", async () => {
      const { repository, aCheck, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aMiss({ provider, model, dseq: "1", deployer: createAkashAddress() }),
        aCheck({ provider, vendor: "NVIDIA", model: model.toUpperCase(), dseq: "2", checkedAt: new Date("2026-10-19T12:00:01Z") })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

      expect(misses).toEqual([{ provider, vendor: "nvidia", model, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: true }]);
    });

    it("counts a miss recorded without a deployer as a deployment and as nobody's", async () => {
      const { repository, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aMiss({ provider, model, dseq: "1" }),
        aMiss({ provider, model, dseq: "2" }),
        aMiss({ provider, model, dseq: "3", deployer: createAkashAddress() })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF });

      expect(misses).toEqual([expect.objectContaining({ missedDeployments: 3, missedDeployers: 1 })]);
    });

    it("reads nothing for a provider whose checks all came before the cutoff", async () => {
      const { repository, aCheck, aMiss } = setup();
      const model = aModel();
      const provider = createAkashAddress();
      await repository.insertMany([
        aMiss({ provider, model, dseq: "1", deployer: createAkashAddress(), checkedAt: new Date("2026-10-17T11:59:59Z") }),
        aCheck({ source: "user-deployment", provider, model, dseq: "2", checkedAt: new Date("2026-10-17T11:00:00Z") })
      ]);

      expect(await repository.findUserDeploymentMissesSinceLastBid({ providers: [provider], models: [{ vendor: "nvidia", model }], since: CUTOFF })).toEqual(
        []
      );
    });

    it("reads each requested model of each requested provider apart, against its own last bid, and nothing else", async () => {
      const { repository, aCheck, aMiss } = setup();
      const [model, otherModel, unrequestedModel] = [aModel(), aModel(), aModel()];
      const [provider, otherProvider, unrequestedProvider] = [createAkashAddress(), createAkashAddress(), createAkashAddress()];
      const deployer = createAkashAddress();
      const beforeTheMisses = new Date("2026-10-18T00:00:00Z");
      const afterTheMisses = new Date("2026-10-19T18:00:00Z");
      await repository.insertMany([
        aMiss({ provider, model, dseq: "1", deployer }),
        aMiss({ provider, model: otherModel, dseq: "2", deployer }),
        aCheck({ source: "user-deployment", provider, model: otherModel, dseq: "3", checkedAt: afterTheMisses }),
        aMiss({ provider: otherProvider, model, dseq: "4", deployer }),
        aCheck({ source: "user-deployment", provider: otherProvider, model, dseq: "5", checkedAt: beforeTheMisses }),
        aCheck({ source: "user-deployment", provider, vendor: "amd", model, dseq: "6", checkedAt: afterTheMisses }),
        aMiss({ provider, model: unrequestedModel, dseq: "7", deployer }),
        aMiss({ provider: unrequestedProvider, model, dseq: "8", deployer })
      ]);

      const misses = await repository.findUserDeploymentMissesSinceLastBid({
        providers: [provider, otherProvider],
        models: [
          { vendor: "nvidia", model },
          { vendor: "nvidia", model: otherModel }
        ],
        since: CUTOFF
      });

      expect(misses).toEqual(
        expect.arrayContaining([
          { provider, vendor: "nvidia", model, missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: false },
          { provider, vendor: "nvidia", model: otherModel, missedDeployments: 0, missedDeployers: 0, bidSinceCutoff: true },
          { provider: otherProvider, vendor: "nvidia", model, missedDeployments: 1, missedDeployers: 1, bidSinceCutoff: true }
        ])
      );
      expect(misses).toHaveLength(3);
    });

    it("reads nothing for no provider or no model", async () => {
      const { repository } = setup();

      expect(await repository.findUserDeploymentMissesSinceLastBid({ providers: [], models: [{ vendor: "nvidia", model: "h100" }], since: CUTOFF })).toEqual(
        []
      );
      expect(await repository.findUserDeploymentMissesSinceLastBid({ providers: [createAkashAddress()], models: [], since: CUTOFF })).toEqual([]);
    });
  });

  function aModel() {
    return `h100-${faker.string.alphanumeric({ length: 8, casing: "lower" })}`;
  }

  function setup() {
    const repository = container.resolve(GpuBidCheckRepository);
    const db = container.resolve<ApiPgDatabase>(POSTGRES_DB);
    const table = resolveTable("GpuBidChecks");

    function aCheck(overrides: Partial<GpuBidCheckInsert> = {}): GpuBidCheckInsert {
      return {
        provider: createAkashAddress(),
        vendor: "nvidia",
        model: "h100",
        source: "pricing-bot",
        dseq: "1234567",
        screened: true,
        bid: true,
        checkedAt: new Date("2026-10-19T12:00:00Z"),
        ...overrides
      };
    }

    function aMiss(overrides: Partial<GpuBidCheckInsert> = {}): GpuBidCheckInsert {
      return aCheck({ source: "user-deployment", bid: false, ...overrides });
    }

    async function findChecks(providers: string[]) {
      return db.select().from(table).where(inArray(table.provider, providers));
    }

    return { repository, aCheck, aMiss, findChecks };
  }
});
