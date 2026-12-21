import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";
import { subHours, subMinutes } from "date-fns";
import { container } from "tsyringe";

import { BID_SCREENING_CONFIG, type BidScreeningConfig } from "@src/bid-screening/providers/config.provider";
import { LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import { type GpuBidCheckInsert, GpuBidCheckRepository } from "@src/deployment/repositories/gpu-bid-check/gpu-bid-check.repository";
import { ProviderGpuBiddingService } from "./provider-gpu-bidding.service";

import { createAkashAddress } from "@test/seeders/akash-address.seeder";

describe(ProviderGpuBiddingService.name, () => {
  describe("addBidding", () => {
    it("flags a provider that bid on none of the last 3 user deployments of the model, from 2 deployers, within 2 hours", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      await record([
        aCheck({ dseq: "1", deployer: first, checkedAt: subMinutes(new Date(), 110) }),
        aCheck({ dseq: "2", deployer: second, checkedAt: subMinutes(new Date(), 30) }),
        aCheck({ dseq: "3", deployer: second, checkedAt: subMinutes(new Date(), 5) })
      ]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: true, lastCheckBidAt: null });
    });

    it("does not flag that provider in report mode", async () => {
      const { provider, record, aCheck, findBidding } = setup({ mode: "report" });
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      await record([aCheck({ dseq: "1", deployer: first }), aCheck({ dseq: "2", deployer: second }), aCheck({ dseq: "3", deployer: second })]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: false, lastCheckBidAt: null });
    });

    it("does not flag a provider that missed only 2 user deployments", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      await record([aCheck({ dseq: "1", deployer: createAkashAddress() }), aCheck({ dseq: "2", deployer: createAkashAddress() })]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: false, lastCheckBidAt: null });
    });

    it("does not flag a provider on the user deployments of a single deployer", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      const deployer = createAkashAddress();
      await record(["1", "2", "3", "4", "5", "6"].map(dseq => aCheck({ dseq, deployer })));

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: false, lastCheckBidAt: null });
    });

    it.each(["user-deployment", "pricing-bot"] as const)(
      "does not flag a provider that bid on a %s check after the user deployments it missed",
      async source => {
        const { record, aCheck, findBidding } = setup();
        const [first, second] = [createAkashAddress(), createAkashAddress()];
        await record([
          aCheck({ dseq: "1", deployer: first, checkedAt: subMinutes(new Date(), 60) }),
          aCheck({ dseq: "2", deployer: second, checkedAt: subMinutes(new Date(), 50) }),
          aCheck({ dseq: "3", deployer: second, checkedAt: subMinutes(new Date(), 40) }),
          aCheck({ dseq: "4", source, bid: true, checkedAt: subMinutes(new Date(), 10) })
        ]);

        expect(await findBidding()).toEqual(expect.objectContaining({ isNotBidding: false }));
      }
    );

    it("flags a provider again on the user deployments it missed after its last bid", async () => {
      const { record, aCheck, findBidding } = setup();
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      await record([
        aCheck({ dseq: "1", deployer: first, bid: true, checkedAt: subMinutes(new Date(), 90) }),
        aCheck({ dseq: "2", deployer: first, checkedAt: subMinutes(new Date(), 60) }),
        aCheck({ dseq: "3", deployer: second, checkedAt: subMinutes(new Date(), 50) }),
        aCheck({ dseq: "4", deployer: second, checkedAt: subMinutes(new Date(), 40) })
      ]);

      expect(await findBidding()).toEqual(expect.objectContaining({ isNotBidding: true }));
    });

    it("does not flag a provider on user deployments it missed more than 2 hours ago", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      const [first, second] = [createAkashAddress(), createAkashAddress()];
      await record([
        aCheck({ dseq: "1", deployer: first, checkedAt: subMinutes(new Date(), 180) }),
        aCheck({ dseq: "2", deployer: second, checkedAt: subMinutes(new Date(), 150) }),
        aCheck({ dseq: "3", deployer: second, checkedAt: subMinutes(new Date(), 125) })
      ]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: false, lastCheckBidAt: null });
    });

    it("still flags a provider listed on every check of the last 48 hours, at least 3, that bid on none", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      await record([
        aCheck({ dseq: "1", source: "pricing-bot", checkedAt: subHours(new Date(), 40) }),
        aCheck({ dseq: "2", source: "pricing-bot", checkedAt: subHours(new Date(), 34) }),
        aCheck({ dseq: "3", source: "pricing-bot", checkedAt: subHours(new Date(), 28) })
      ]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: true, lastCheckBidAt: null });
    });

    it("still does not flag a provider that missed 2 checks of the last 48 hours and bid on the one before", async () => {
      const { provider, record, aCheck, findBidding } = setup();
      const lastBidAt = subHours(new Date(), 40);
      await record([
        aCheck({ dseq: "1", source: "pricing-bot", bid: true, checkedAt: lastBidAt }),
        aCheck({ dseq: "2", source: "pricing-bot", checkedAt: subHours(new Date(), 34) }),
        aCheck({ dseq: "3", source: "pricing-bot", checkedAt: subHours(new Date(), 28) })
      ]);

      expect(await findBidding()).toEqual({ owner: provider, isNotBidding: false, lastCheckBidAt: lastBidAt.toISOString() });
    });
  });

  function setup(input: { mode?: BidScreeningConfig["PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE"] } = {}) {
    const repository = container.resolve(GpuBidCheckRepository);
    const service = new ProviderGpuBiddingService(
      repository,
      { ...container.resolve(BID_SCREENING_CONFIG), PROVIDER_SILENT_ON_USER_DEPLOYMENTS_MODE: input.mode ?? "enforce" },
      container.resolve(LOGGER_FACTORY)
    );
    const provider = createAkashAddress();
    const model = `rtx3060-${faker.string.alphanumeric({ length: 8, casing: "lower" })}`;

    function aCheck(overrides: Partial<GpuBidCheckInsert> = {}): GpuBidCheckInsert {
      return {
        provider,
        vendor: "nvidia",
        model,
        source: "user-deployment",
        dseq: "1234567",
        screened: true,
        bid: false,
        checkedAt: subMinutes(new Date(), 10),
        ...overrides
      };
    }

    async function findBidding() {
      const screening = await service.addBidding({ providers: [{ owner: provider }] }, [{ vendor: "nvidia", model }]);
      return (screening as { providers: unknown[] }).providers[0];
    }

    return { provider, record: (checks: GpuBidCheckInsert[]) => repository.insertMany(checks), aCheck, findBidding };
  }
});
