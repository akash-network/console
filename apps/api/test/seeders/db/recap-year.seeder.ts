import { Bid } from "@akashnetwork/database/dbSchemas/akash";
import { faker } from "@faker-js/faker";

import { yearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import { createAkashAddress } from "../akash-address.seeder";
import { createAkashBlock } from "../akash-block.seeder";
import { createDeployment } from "../deployment.seeder";
import { createDeploymentGroup } from "../deployment-group.seeder";
import { createDeploymentGroupResource } from "../deployment-group-resource.seeder";
import { createLease } from "../lease.seeder";
import { createProvider } from "../provider.seeder";

const HOUR_MS = 60 * 60 * 1000;

interface SeededDeployment {
  id: string;
  owner: string;
  dseq: string;
}

/** A recap year far in the future on its own stretch of block heights, so tests sharing the chain database never see each other's blocks. */
export function seedRecapYear(year = faker.number.int({ min: 2100, max: 9000 })) {
  const window = yearRecapWindow(year);
  const origin = Date.UTC(year - 1, 0, 1);
  const baseHeight = faker.number.int({ min: 10_000_000, max: 2_000_000_000 });
  const seededHeights = new Set<number>();

  /** A moment of the recap year, or of the year before or after it, as `MM-DDTHH:mm`. */
  function at(monthDayTime: string, yearOffset = 0): Date {
    return new Date(`${year + yearOffset}-${monthDayTime}:00.000Z`);
  }

  async function blockAt(datetime: Date): Promise<number> {
    const height = baseHeight + Math.round((datetime.getTime() - origin) / HOUR_MS);
    if (!seededHeights.has(height)) {
      seededHeights.add(height);
      await createAkashBlock({ height, datetime });
    }

    return height;
  }

  async function deployment(owner: string, createdAt: Date): Promise<SeededDeployment> {
    const { id, dseq } = await createDeployment({ owner, dseq: faker.string.numeric(12), createdHeight: await blockAt(createdAt) });

    return { id, owner, dseq };
  }

  async function lease(
    { id, owner, dseq }: SeededDeployment,
    input: {
      createdAt: Date;
      closedAt?: Date;
      providerAddress?: string;
      gseq?: number;
      cpuUnits?: number;
      gpuUnits?: number;
      gpuModels?: string[];
      memoryQuantity?: number;
      ephemeralStorageQuantity?: number;
      persistentStorageQuantity?: number;
    }
  ) {
    const gseq = input.gseq ?? 1;
    const group = await createDeploymentGroup({ deploymentId: id, owner, dseq, gseq });
    for (const gpuModel of input.gpuModels ?? []) {
      await createDeploymentGroupResource({ deploymentGroupId: group.id, gpuUnits: input.gpuUnits, gpuModel });
    }

    return await createLease({
      deploymentId: id,
      deploymentGroupId: group.id,
      owner,
      dseq,
      gseq,
      oseq: 1,
      providerAddress: input.providerAddress ?? (await createProvider()).owner,
      createdHeight: await blockAt(input.createdAt),
      closedHeight: input.closedAt && (await blockAt(input.closedAt)),
      cpuUnits: input.cpuUnits,
      gpuUnits: input.gpuUnits ?? 0,
      memoryQuantity: input.memoryQuantity,
      ephemeralStorageQuantity: input.ephemeralStorageQuantity,
      persistentStorageQuantity: input.persistentStorageQuantity
    });
  }

  async function bid(owner: string, createdAt: Date) {
    await Bid.create({
      owner,
      dseq: faker.string.numeric(12),
      gseq: 1,
      oseq: 1,
      provider: createAkashAddress(),
      price: 1,
      createdHeight: await blockAt(createdAt)
    });
  }

  return { year, window, at, blockAt, deployment, lease, bid };
}
