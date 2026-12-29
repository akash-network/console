import { Lease } from "@akashnetwork/database/dbSchemas/akash";
import { faker } from "@faker-js/faker";
import { container } from "tsyringe";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { CHAIN_DB } from "@src/chain";
import { LeaseRepository } from "./lease.repository";

import { createAkashAddress, createAkashBlock, createDeployment, createDeploymentGroup, createLease, createProvider } from "@test/seeders";

describe(LeaseRepository.name, () => {
  beforeAll(async () => {
    await container.resolve(CHAIN_DB).authenticate();
  });

  describe("findActiveLeasesOfDeploymentsOnProviders", () => {
    it("returns the active lease a deployment holds on an unreachable provider", async () => {
      const { repository } = setup();
      const darkProvider = await seedProvider();
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider });

      const found = await repository.findActiveLeasesOfDeploymentsOnProviders([darkProvider]);

      expect(found).toContainEqual({ owner: deployment.owner, dseq: deployment.dseq, providerAddress: darkProvider });
    });

    it("also returns the leases that deployment holds on providers that are still answering", async () => {
      const { repository } = setup();
      const [darkProvider, healthyProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider, gseq: 1 });
      await seedLease(deployment, { providerAddress: healthyProvider, gseq: 2 });

      const found = await repository.findActiveLeasesOfDeploymentsOnProviders([darkProvider]);

      const ours = found.filter(lease => lease.owner === deployment.owner);
      expect(ours.map(lease => lease.providerAddress).sort()).toEqual([darkProvider, healthyProvider].sort());
    });

    it("ignores leases that have already been closed", async () => {
      const { repository } = setup();
      const darkProvider = await seedProvider();
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider, closedHeight: 10_000 });

      const found = await repository.findActiveLeasesOfDeploymentsOnProviders([darkProvider]);

      expect(found.map(row => row.owner)).not.toContain(deployment.owner);
    });

    it("leaves out deployments that never touched an unreachable provider", async () => {
      const { repository } = setup();
      const [darkProvider, healthyProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: healthyProvider });

      const found = await repository.findActiveLeasesOfDeploymentsOnProviders([darkProvider]);

      expect(found.map(row => row.owner)).not.toContain(deployment.owner);
    });

    it("returns nothing when no provider is unreachable", async () => {
      const { repository } = setup();

      const found = await repository.findActiveLeasesOfDeploymentsOnProviders([]);

      expect(found).toEqual([]);
    });
  });

  describe("findLatestLeasesOf", () => {
    it("returns the newest lease of each placement, closed or not, with its price", async () => {
      const { repository } = setup();
      const [first, second] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: first, oseq: 1, closedHeight: 10 });
      await seedLease(deployment, { providerAddress: second, oseq: 2, price: 12.5, denom: "uact" });
      await seedLease(deployment, { providerAddress: first, gseq: 2, closedHeight: 20, price: 3, denom: "uakt" });

      const found = await repository.findLatestLeasesOf([{ owner: deployment.owner, dseq: deployment.dseq }]);

      const { owner, dseq } = deployment;
      expect(found).toEqual([
        { owner, dseq, gseq: 1, oseq: 2, provider: second, price: { denom: "uact", amount: "12.5" }, isClosed: false },
        { owner, dseq, gseq: 2, oseq: 1, provider: first, price: { denom: "uakt", amount: "3" }, isClosed: true }
      ]);
    });

    it("leaves out closed deployments and another owner's deployment with the same dseq", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const [closed, open] = await Promise.all([seedDeployment({ closedHeight: 30 }), seedDeployment()]);
      const namesake = await seedDeployment({ dseq: open.dseq });
      for (const deployment of [closed, open, namesake]) await seedLease(deployment, { providerAddress: provider, closedHeight: 30 });

      const found = await repository.findLatestLeasesOf([closed, open].map(({ owner, dseq }) => ({ owner, dseq })));

      expect(found.map(({ owner }) => owner)).toEqual([open.owner]);
    });

    it("asks nothing when there is no deployment to look up", async () => {
      const { repository } = setup();

      expect(await repository.findLatestLeasesOf([])).toEqual([]);
    });
  });

  describe("findActiveLeasesOfDeployment", () => {
    it("returns every active lease of the deployment, dark provider or not", async () => {
      const { repository } = setup();
      const [darkProvider, healthyProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider, gseq: 1 });
      await seedLease(deployment, { providerAddress: healthyProvider, gseq: 2 });

      const found = await repository.findActiveLeasesOfDeployment(deployment.owner, deployment.dseq);

      expect(found.map(lease => lease.providerAddress).sort()).toEqual([darkProvider, healthyProvider].sort());
    });

    it("ignores leases that have already been closed", async () => {
      const { repository } = setup();
      const darkProvider = await seedProvider();
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider, closedHeight: 10_000 });

      const found = await repository.findActiveLeasesOfDeployment(deployment.owner, deployment.dseq);

      expect(found).toEqual([]);
    });

    it("leaves out the leases of other deployments the owner holds", async () => {
      const { repository } = setup();
      const darkProvider = await seedProvider();
      const deployment = await seedDeployment();
      const otherDeployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: darkProvider });
      await seedLease(otherDeployment, { providerAddress: darkProvider });

      const found = await repository.findActiveLeasesOfDeployment(deployment.owner, deployment.dseq);

      expect(found).toEqual([{ owner: deployment.owner, dseq: deployment.dseq, providerAddress: darkProvider }]);
    });
  });

  describe("findActiveLeaseRates", () => {
    it("sums the price of every open lease a deployment holds", async () => {
      const { repository } = setup();
      const [firstProvider, secondProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: firstProvider, gseq: 1, price: 30 });
      await seedLease(deployment, { providerAddress: secondProvider, gseq: 2, price: 20 });

      const found = await repository.findActiveLeaseRates(deployment.owner, [deployment.dseq]);

      expect(found).toEqual([{ dseq: deployment.dseq, blockRate: 50 }]);
    });

    it("leaves out closed leases", async () => {
      const { repository } = setup();
      const [openProvider, closedProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: openProvider, gseq: 1, price: 30 });
      await seedLease(deployment, { providerAddress: closedProvider, gseq: 2, price: 20, closedHeight: 10_000 });

      const found = await repository.findActiveLeaseRates(deployment.owner, [deployment.dseq]);

      expect(found).toEqual([{ dseq: deployment.dseq, blockRate: 30 }]);
    });

    it("omits a deployment whose leases are all closed", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const deployment = await seedDeployment();
      await seedLease(deployment, { providerAddress: provider, price: 30, closedHeight: 10_000 });

      const found = await repository.findActiveLeaseRates(deployment.owner, [deployment.dseq]);

      expect(found).toEqual([]);
    });

    it("returns nothing when no deployment is given", async () => {
      const { repository } = setup();

      const found = await repository.findActiveLeaseRates(createAkashAddress(), []);

      expect(found).toEqual([]);
    });
  });

  describe("sumLivePricesPerDeployment", () => {
    it("sums the price of every live lease of each deployment the owner holds", async () => {
      const { repository } = setup();
      const [firstProvider, secondProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const owner = createAkashAddress();
      const [web, worker] = await Promise.all([seedDeployment({ owner }), seedDeployment({ owner })]);
      await seedLease(web, { providerAddress: firstProvider, gseq: 1, price: 1.25, denom: "uact" });
      await seedLease(web, { providerAddress: secondProvider, gseq: 2, price: 0.5, denom: "uact" });
      await seedLease(worker, { providerAddress: firstProvider, price: 3, denom: "uact" });

      const found = await repository.sumLivePricesPerDeployment(owner);

      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([
          { dseq: web.dseq, denom: "uact", price: 1.75 },
          { dseq: worker.dseq, denom: "uact", price: 3 }
        ])
      );
    });

    it("leaves out closed leases, and a deployment whose leases are all closed", async () => {
      const { repository } = setup();
      const [openProvider, closedProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const owner = createAkashAddress();
      const [running, closed] = await Promise.all([seedDeployment({ owner }), seedDeployment({ owner })]);
      await seedLease(running, { providerAddress: openProvider, gseq: 1, price: 2, denom: "uact" });
      await seedLease(running, { providerAddress: closedProvider, gseq: 2, price: 5, denom: "uact", closedHeight: 10_000 });
      await seedLease(closed, { providerAddress: openProvider, price: 9, denom: "uact", closedHeight: 10_000 });

      const found = await repository.sumLivePricesPerDeployment(owner);

      expect(found).toEqual([{ dseq: running.dseq, denom: "uact", price: 2 }]);
    });

    it("keeps the leases of a deployment priced in different denoms apart", async () => {
      const { repository } = setup();
      const [firstProvider, secondProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const owner = createAkashAddress();
      const deployment = await seedDeployment({ owner });
      await seedLease(deployment, { providerAddress: firstProvider, gseq: 1, price: 2, denom: "uact" });
      await seedLease(deployment, { providerAddress: secondProvider, gseq: 2, price: 4, denom: "uakt" });

      const found = await repository.sumLivePricesPerDeployment(owner);

      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([
          { dseq: deployment.dseq, denom: "uact", price: 2 },
          { dseq: deployment.dseq, denom: "uakt", price: 4 }
        ])
      );
    });

    it("leaves out the live leases of other owners", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const owner = createAkashAddress();
      const [ours, theirs] = await Promise.all([seedDeployment({ owner }), seedDeployment()]);
      await seedLease(ours, { providerAddress: provider, price: 2, denom: "uact" });
      await seedLease(theirs, { providerAddress: provider, price: 8, denom: "uact" });

      const found = await repository.sumLivePricesPerDeployment(owner);

      expect(found).toEqual([{ dseq: ours.dseq, denom: "uact", price: 2 }]);
    });

    it("returns nothing for an owner holding no lease", async () => {
      const { repository } = setup();

      const found = await repository.sumLivePricesPerDeployment(createAkashAddress());

      expect(found).toEqual([]);
    });
  });

  describe("findByDeployments", () => {
    it("returns every lease of the deployments asked about, open or closed, in one read", async () => {
      const { repository } = setup();
      const [firstProvider, secondProvider] = await Promise.all([seedProvider(), seedProvider()]);
      const owner = createAkashAddress();
      const first = await seedDeployment({ owner });
      const second = await seedDeployment({ owner });
      await seedLease(first, { providerAddress: firstProvider, gseq: 1, closedHeight: 10_000 });
      await seedLease(first, { providerAddress: secondProvider, gseq: 2 });
      await seedLease(second, { providerAddress: firstProvider, gseq: 1, closedHeight: 10_000 });

      const leases = await repository.findByDeployments({ owner, dseqs: [first.dseq, second.dseq] });

      expect(leases.map(lease => [lease.dseq, lease.gseq])).toEqual(
        expect.arrayContaining([
          [first.dseq, 1],
          [first.dseq, 2],
          [second.dseq, 1]
        ])
      );
      expect(leases).toHaveLength(3);
    });

    it("leaves out the leases of the owner's other deployments", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const owner = createAkashAddress();
      const asked = await seedDeployment({ owner });
      const other = await seedDeployment({ owner });
      await seedLease(asked, { providerAddress: provider });
      await seedLease(other, { providerAddress: provider });

      const leases = await repository.findByDeployments({ owner, dseqs: [asked.dseq] });

      expect(leases.map(lease => lease.dseq)).toEqual([asked.dseq]);
    });

    it("leaves out another owner's lease on the same dseq", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const mine = await seedDeployment({ owner: createAkashAddress() });
      const theirs = await seedDeployment({ owner: createAkashAddress(), dseq: mine.dseq });
      await seedLease(mine, { providerAddress: provider });
      await seedLease(theirs, { providerAddress: provider });

      const leases = await repository.findByDeployments({ owner: mine.owner, dseqs: [mine.dseq] });

      expect(leases.map(lease => lease.owner)).toEqual([mine.owner]);
    });

    it("orders a deployment's leases by group and then by order", async () => {
      const { repository } = setup();
      const provider = await seedProvider();
      const deployment = await seedDeployment({ owner: createAkashAddress() });
      await seedLease(deployment, { providerAddress: provider, gseq: 2, oseq: 1 });
      await seedLease(deployment, { providerAddress: provider, gseq: 1, oseq: 2 });
      await seedLease(deployment, { providerAddress: provider, gseq: 1, oseq: 1 });

      const leases = await repository.findByDeployments({ owner: deployment.owner, dseqs: [deployment.dseq] });

      expect(leases.map(lease => [lease.gseq, lease.oseq])).toEqual([
        [1, 1],
        [1, 2],
        [2, 1]
      ]);
    });

    it("returns nothing when no deployment is given", async () => {
      const { repository } = setup();

      await expect(repository.findByDeployments({ owner: createAkashAddress(), dseqs: [] })).resolves.toEqual([]);
    });
  });

  describe("findLeasesWithPagination", () => {
    it("returns the page with the total of the owner's leases when a total is requested", async () => {
      const { repository } = setup();
      const deployment = await seedDeploymentWithLeases(3);

      const page = await repository.findLeasesWithPagination({ owner: deployment.owner, limit: 2, countTotal: true });

      expect(page.rows).toHaveLength(2);
      expect(page).toMatchObject({ total: 3 });
    });

    it("tells whether a next page exists without counting the owner's leases when no total is requested", async () => {
      const { repository } = setup();
      const deployment = await seedDeploymentWithLeases(3);
      const count = vi.spyOn(Lease, "count");
      onTestFinished(() => count.mockRestore());

      const firstPage = await repository.findLeasesWithPagination({ owner: deployment.owner, limit: 2, countTotal: false });
      const lastPage = await repository.findLeasesWithPagination({ owner: deployment.owner, skip: 2, limit: 2, countTotal: false });

      expect(firstPage).toEqual({ rows: [expect.anything(), expect.anything()], hasNextPage: true });
      expect(lastPage).toEqual({ rows: [expect.anything()], hasNextPage: false });
      expect(count).not.toHaveBeenCalled();
    });

    it("reads the page a pagination key points to", async () => {
      const { repository } = setup();
      const deployment = await seedDeploymentWithLeases(3);

      const page = await repository.findLeasesWithPagination({ owner: deployment.owner, key: "2", limit: 2, countTotal: false });

      expect(page).toEqual({ rows: [expect.anything()], hasNextPage: false });
    });
  });

  describe("findGpuLeasePricesOfDeployments", () => {
    it("returns the price, gpu units and creation day of each gpu lease of the asked deployments", async () => {
      const { repository } = setup();
      const [provider, deployment, otherDeployment] = await Promise.all([seedProvider(), seedDeployment(), seedDeployment()]);
      const block = await createAkashBlock({
        height: faker.number.int({ min: 20_000_000, max: 30_000_000 }),
        dayId: faker.string.uuid(),
        datetime: new Date("2026-11-03T04:05:06Z")
      });
      await createLease({
        ...(await leaseOf(deployment, 2)),
        providerAddress: provider,
        oseq: 3,
        createdHeight: block.height,
        gpuUnits: 4,
        price: 1234.5,
        denom: "uact"
      });
      await createLease({ ...(await leaseOf(deployment, 3)), providerAddress: provider, createdHeight: block.height, gpuUnits: 0 });
      await createLease({ ...(await leaseOf(otherDeployment, 1)), providerAddress: provider, createdHeight: block.height, gpuUnits: 1 });

      const found = await repository.findGpuLeasePricesOfDeployments([deployment.id]);

      expect(found).toEqual([
        {
          deploymentId: deployment.id,
          providerAddress: provider,
          gseq: 2,
          oseq: 3,
          price: 1234.5,
          denom: "uact",
          gpuUnits: 4,
          dayId: block.dayId,
          createdAt: new Date("2026-11-03T04:05:06Z")
        }
      ]);
    });

    it("returns nothing when no deployment is asked for", async () => {
      const { repository } = setup();

      expect(await repository.findGpuLeasePricesOfDeployments([])).toEqual([]);
    });

    async function leaseOf(deployment: { id: string; owner: string; dseq: string }, gseq: number) {
      const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: deployment.owner, dseq: deployment.dseq, gseq });
      return { deploymentId: deployment.id, deploymentGroupId: group.id, owner: deployment.owner, dseq: deployment.dseq, gseq };
    }
  });

  describe("sumSpendByOwnerBetweenHeights", () => {
    it("charges a lease open through the whole range for every block in it", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 2 });

      expect(await spendOf(repository, range, owner)).toBe(2000);
    });

    it("charges a lease created inside the range from its creation to the last block", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const createdMidway = await seedPricedLease({ createdHeight: range.firstHeight + 500, predictedClosedHeight: range.lastHeight + 3000, price: 2 });
      const createdOnLastBlock = await seedPricedLease({ createdHeight: range.lastHeight, predictedClosedHeight: range.lastHeight + 3000, price: 2 });

      expect(await spendOf(repository, range, createdMidway)).toBe(1000);
      expect(await spendOf(repository, range, createdOnLastBlock)).toBe(2);
    });

    it("stops charging at the close", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({
        createdHeight: range.firstHeight - 500,
        closedHeight: range.firstHeight + 200,
        predictedClosedHeight: range.lastHeight + 3000,
        price: 2
      });

      expect(await spendOf(repository, range, owner)).toBe(400);
    });

    it("stops charging where the escrow was predicted to run out when the close came later", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({
        createdHeight: range.firstHeight - 500,
        closedHeight: range.firstHeight + 800,
        predictedClosedHeight: range.firstHeight + 300,
        price: 2
      });

      expect(await spendOf(repository, range, owner)).toBe(600);
    });

    it("stops charging an open lease where its escrow is predicted to run out", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.firstHeight + 250, price: 2 });

      expect(await spendOf(repository, range, owner)).toBe(500);
    });

    it("charges until the close when the prediction predates the lease", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({
        createdHeight: range.firstHeight - 500,
        closedHeight: range.firstHeight + 400,
        predictedClosedHeight: range.firstHeight - 900,
        price: 2
      });

      expect(await spendOf(repository, range, owner)).toBe(800);
    });

    it("leaves out leases that ended by the first block or started after the last", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const closedOnFirstBlock = await seedPricedLease({
        createdHeight: range.firstHeight - 500,
        closedHeight: range.firstHeight,
        predictedClosedHeight: range.lastHeight + 3000,
        price: 2
      });
      const ranOutBefore = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.firstHeight - 100, price: 2 });
      const createdAfter = await seedPricedLease({ createdHeight: range.lastHeight + 1, predictedClosedHeight: range.lastHeight + 3000, price: 2 });

      const owners = (await repository.sumSpendByOwnerBetweenHeights({ ...range, aktPrice: 1 })).map(spend => spend.owner);

      expect(owners).not.toContain(closedOnFirstBlock);
      expect(owners).not.toContain(ranOutBefore);
      expect(owners).not.toContain(createdAfter);
    });

    it("converts AKT prices at the given AKT price and takes USD-pegged prices as they are", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const inAkt = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 10, denom: "uakt" });
      const inAct = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 3, denom: "uact" });
      const inUsdc = await seedPricedLease({
        createdHeight: range.firstHeight - 500,
        predictedClosedHeight: range.lastHeight + 3000,
        price: 4,
        denom: "uusdc"
      });

      const spends = await repository.sumSpendByOwnerBetweenHeights({ ...range, aktPrice: 0.5 });

      expect(spends).toEqual(
        expect.arrayContaining([
          { owner: inAkt, uusdSpent: 5000 },
          { owner: inAct, uusdSpent: 3000 },
          { owner: inUsdc, uusdSpent: 4000 }
        ])
      );
    });

    it("adds up every lease of an owner", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 2 });
      await seedPricedLease({ owner, createdHeight: range.firstHeight + 900, predictedClosedHeight: range.lastHeight + 3000, price: 5 });

      expect(await spendOf(repository, range, owner)).toBe(2500);
    });

    it("returns only the given owner's spend when one is named", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      const owner = await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 2 });
      await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 9 });

      const spends = await repository.sumSpendByOwnerBetweenHeights({ ...range, aktPrice: 1, owner });

      expect(spends).toEqual([{ owner, uusdSpent: 2000 }]);
    });

    it("returns nothing for a named owner with no lease open in the range", async () => {
      const { repository, range, seedPricedLease } = setupHeightRange();
      await seedPricedLease({ createdHeight: range.firstHeight - 500, predictedClosedHeight: range.lastHeight + 3000, price: 2 });

      const spends = await repository.sumSpendByOwnerBetweenHeights({ ...range, aktPrice: 1, owner: createAkashAddress() });

      expect(spends).toEqual([]);
    });

    async function spendOf(repository: LeaseRepository, range: { firstHeight: number; lastHeight: number }, owner: string) {
      const spends = await repository.sumSpendByOwnerBetweenHeights({ ...range, aktPrice: 1 });

      return spends.find(spend => spend.owner === owner)?.uusdSpent;
    }

    function setupHeightRange() {
      const firstHeight = faker.number.int({ min: 100_000_000, max: 2_000_000_000 });
      const range = { firstHeight, lastHeight: firstHeight + 999 };

      async function seedPricedLease(input: {
        owner?: string;
        createdHeight: number;
        closedHeight?: number;
        predictedClosedHeight: number;
        price: number;
        denom?: string;
      }) {
        const [deployment, providerAddress] = await Promise.all([seedDeployment({ owner: input.owner }), seedProvider()]);
        const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: deployment.owner, dseq: deployment.dseq, gseq: 1 });
        await createLease({
          providerAddress,
          deploymentId: deployment.id,
          deploymentGroupId: group.id,
          owner: deployment.owner,
          dseq: deployment.dseq,
          gseq: 1,
          oseq: 1,
          createdHeight: input.createdHeight,
          closedHeight: input.closedHeight,
          predictedClosedHeight: input.predictedClosedHeight.toString(),
          price: input.price,
          denom: input.denom ?? "uact"
        });

        return deployment.owner;
      }

      return { repository: container.resolve(LeaseRepository), range, seedPricedLease };
    }
  });

  function setup() {
    return { repository: container.resolve(LeaseRepository) };
  }
});

async function seedProvider() {
  const provider = await createProvider();
  return provider.owner;
}

async function seedDeployment(input: { owner?: string; dseq?: string; closedHeight?: number } = {}) {
  const deployment = await createDeployment({ ...input, owner: input.owner ?? createAkashAddress(), dseq: input.dseq ?? faker.string.numeric(10) });
  return { id: deployment.id, owner: deployment.owner, dseq: deployment.dseq };
}

async function seedDeploymentWithLeases(leaseCount: number) {
  const [provider, deployment] = await Promise.all([seedProvider(), seedDeployment()]);
  for (let gseq = 1; gseq <= leaseCount; gseq++) {
    await seedLease(deployment, { providerAddress: provider, gseq });
  }
  return deployment;
}

async function seedLease(
  deployment: { id: string; owner: string; dseq: string },
  overrides: { providerAddress: string; gseq?: number; oseq?: number; closedHeight?: number; price?: number; denom?: string; gpuUnits?: number }
) {
  const gseq = overrides.gseq ?? 1;
  const group = await createDeploymentGroup({ deploymentId: deployment.id, owner: deployment.owner, dseq: deployment.dseq, gseq });

  return await createLease({
    deploymentId: deployment.id,
    deploymentGroupId: group.id,
    owner: deployment.owner,
    dseq: deployment.dseq,
    gseq,
    oseq: overrides.oseq ?? 1,
    providerAddress: overrides.providerAddress,
    closedHeight: overrides.closedHeight,
    price: overrides.price,
    denom: overrides.denom,
    ...(overrides.gpuUnits !== undefined && { gpuUnits: overrides.gpuUnits })
  });
}
