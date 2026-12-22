import { container } from "tsyringe";
import { beforeAll, describe, expect, it } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { YearRecapActivityRepository } from "./year-recap-activity.repository";

import { createAkashAddress, createProvider } from "@test/seeders";
import { seedRecapYear } from "@test/seeders/db/recap-year.seeder";

const GB = 1024 ** 3;

describe(YearRecapActivityRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  describe("findHeightRange", () => {
    it("spans the first to the last block of the window, leaving out the blocks just outside it", async () => {
      const { repository, recapYear } = setup();
      await recapYear.blockAt(recapYear.at("12-31T23:00", -1));
      const first = await recapYear.blockAt(recapYear.at("01-01T00:00"));
      await recapYear.blockAt(recapYear.at("06-15T00:00"));
      const last = await recapYear.blockAt(recapYear.at("11-30T23:00"));
      await recapYear.blockAt(recapYear.at("12-01T00:00"));

      await expect(repository.findHeightRange(recapYear.window)).resolves.toEqual({ fromHeight: first, toHeight: last });
    });

    it("answers nothing when the chain has no block in the window", async () => {
      const { repository, recapYear } = setup();

      await expect(repository.findHeightRange(recapYear.window)).resolves.toBeUndefined();
    });
  });

  describe("countDeploymentsPerOwner", () => {
    it("counts each owner's deployments created in the range and leaves out owners with none", async () => {
      const { repository, recapYear } = setup();
      const [busy, quiet, idle, stranger] = [createAkashAddress(), createAkashAddress(), createAkashAddress(), createAkashAddress()];
      await recapYear.deployment(busy, recapYear.at("12-31T23:00", -1));
      await recapYear.deployment(busy, recapYear.at("01-01T00:00"));
      await recapYear.deployment(busy, recapYear.at("11-30T23:00"));
      await recapYear.deployment(busy, recapYear.at("12-01T00:00"));
      await recapYear.deployment(quiet, recapYear.at("05-01T00:00"));
      await recapYear.deployment(stranger, recapYear.at("05-01T00:00"));
      const range = await rangeOf(repository, recapYear);

      const counts = await repository.countDeploymentsPerOwner([busy, quiet, idle], range);

      expect(counts).toHaveLength(2);
      expect(counts).toEqual(
        expect.arrayContaining([
          { owner: busy, deployments: 2 },
          { owner: quiet, deployments: 1 }
        ])
      );
    });

    it("answers nothing for no owners", async () => {
      const { repository } = setup();

      await expect(repository.countDeploymentsPerOwner([], { fromHeight: 1, toHeight: 2 })).resolves.toEqual([]);
    });
  });

  describe("countDeploymentsPerDay", () => {
    it("groups the owner's deployments in the range by the UTC day they were created on, earliest first", async () => {
      const { repository, recapYear } = setup();
      const owner = createAkashAddress();
      await recapYear.deployment(owner, recapYear.at("12-31T23:00", -1));
      await recapYear.deployment(owner, recapYear.at("03-02T23:00"));
      await recapYear.deployment(owner, recapYear.at("03-01T01:00"));
      await recapYear.deployment(owner, recapYear.at("03-01T22:00"));
      await recapYear.deployment(createAkashAddress(), recapYear.at("03-01T01:00"));
      await recapYear.deployment(owner, recapYear.at("12-01T00:00"));

      const perDay = await repository.countDeploymentsPerDay(owner, await rangeOf(repository, recapYear));

      expect(perDay).toEqual([
        { date: `${recapYear.year}-03-01`, deployments: 2 },
        { date: `${recapYear.year}-03-02`, deployments: 1 }
      ]);
    });
  });

  describe("countBids", () => {
    it("counts the bids the owner received in the range", async () => {
      const { repository, recapYear } = setup();
      const owner = createAkashAddress();
      await recapYear.bid(owner, recapYear.at("12-31T23:00", -1));
      await recapYear.bid(owner, recapYear.at("01-01T00:00"));
      await recapYear.bid(owner, recapYear.at("11-30T23:00"));
      await recapYear.bid(createAkashAddress(), recapYear.at("06-01T00:00"));
      await recapYear.bid(owner, recapYear.at("12-01T00:00"));

      await expect(repository.countBids(owner, await rangeOf(repository, recapYear))).resolves.toBe(2);
    });

    it("counts zero for an owner nobody bid for", async () => {
      const { repository, recapYear } = setup();
      await recapYear.blockAt(recapYear.at("06-01T00:00"));

      await expect(repository.countBids(createAkashAddress(), await rangeOf(repository, recapYear))).resolves.toBe(0);
    });
  });

  describe("findLeases", () => {
    it("returns a lease with when it ran, where, and what it held, naming each gpu by its model alone and leaving wildcards out", async () => {
      const { repository, recapYear } = setup();
      const owner = createAkashAddress();
      const provider = await createProvider({ ipCountry: "Germany" });
      const deployment = await recapYear.deployment(owner, recapYear.at("03-01T00:00"));
      await recapYear.lease(deployment, {
        createdAt: recapYear.at("03-01T00:00"),
        closedAt: recapYear.at("03-05T00:00"),
        providerAddress: provider.owner,
        cpuUnits: 16000,
        gpuUnits: 2,
        gpuModels: ["h100/ram/80Gi", "H100", "a100/interface/sxm", "*", "*/ram/80Gi"],
        memoryQuantity: 64 * GB,
        ephemeralStorageQuantity: 100 * GB,
        persistentStorageQuantity: 400 * GB
      });

      const leases = await repository.findLeases(owner, await rangeOf(repository, recapYear));

      expect(leases).toEqual([
        {
          dseq: deployment.dseq,
          providerAddress: provider.owner,
          country: "Germany",
          createdAt: recapYear.at("03-01T00:00"),
          closedAt: recapYear.at("03-05T00:00"),
          cpuUnits: 16000,
          gpuUnits: 2,
          memoryBytes: 64 * GB,
          storageBytes: 500 * GB,
          gpuModels: ["a100", "h100"]
        }
      ]);
    });

    it("returns an open lease on a provider the indexer could not locate, with no close time, country or gpu model", async () => {
      const { repository, recapYear } = setup();
      const owner = createAkashAddress();
      const provider = await createProvider();
      await provider.update({ ipCountry: null });
      await recapYear.lease(await recapYear.deployment(owner, recapYear.at("03-01T00:00")), {
        createdAt: recapYear.at("03-01T00:00"),
        providerAddress: provider.owner
      });

      const leases = await repository.findLeases(owner, await rangeOf(repository, recapYear));

      expect(leases).toEqual([expect.objectContaining({ closedAt: null, country: null, gpuModels: [] })]);
    });

    it("keeps the leases that ran at some point in the range and leaves out the ones wholly before or after it, and other owners'", async () => {
      const { repository, recapYear } = setup();
      const owner = createAkashAddress();
      const before = recapYear.at("11-01T00:00", -1);
      const seed = async (dseqOwner: string, createdAt: Date, closedAt?: Date) =>
        (await recapYear.lease(await recapYear.deployment(dseqOwner, createdAt), { createdAt, closedAt })).dseq;
      await recapYear.blockAt(recapYear.at("01-01T00:00"));
      await seed(owner, before, recapYear.at("12-31T23:00", -1));
      const closedOnFirstBlock = await seed(owner, before, recapYear.at("01-01T00:00"));
      const stillOpen = await seed(owner, before);
      const openedOnLastBlock = await seed(owner, recapYear.at("11-30T23:00"));
      await seed(owner, recapYear.at("12-01T00:00"));
      await seed(createAkashAddress(), recapYear.at("06-01T00:00"));

      const leases = await repository.findLeases(owner, await rangeOf(repository, recapYear));

      expect(leases.map(lease => lease.dseq).sort()).toEqual([closedOnFirstBlock, stillOpen, openedOnLastBlock].sort());
    });
  });

  async function rangeOf(repository: YearRecapActivityRepository, recapYear: ReturnType<typeof seedRecapYear>) {
    const range = await repository.findHeightRange(recapYear.window);
    if (!range) throw new Error("Seed a block in the recap window first");

    return range;
  }

  function setup() {
    return { repository: container.resolve(YearRecapActivityRepository), recapYear: seedRecapYear() };
  }
});
