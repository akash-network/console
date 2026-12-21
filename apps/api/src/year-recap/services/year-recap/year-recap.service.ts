import { singleton } from "tsyringe";

import { GpuFormattingService } from "@src/gpu/services/gpu-formatting/gpu-formatting.service";
import type { UserOutput } from "@src/user/repositories";
import { rankAmong } from "@src/year-recap/lib/year-recap-rank/year-recap-rank";
import { summarizeYearActivity, type YearRecapActivity } from "@src/year-recap/lib/year-recap-summary/year-recap-summary";
import { buildYearRecapView, type YearRecapView } from "@src/year-recap/lib/year-recap-view/year-recap-view";
import type { YearRecapWindow } from "@src/year-recap/lib/year-recap-window/year-recap-window";
import { YearRecapActivityRepository } from "@src/year-recap/repositories/year-recap-activity/year-recap-activity.repository";
import { YearRecapAudienceRepository } from "@src/year-recap/repositories/year-recap-audience/year-recap-audience.repository";

export interface YearRecapBuilder {
  userId: string;
  address: string;
  deployments: number;
  topPercent: number;
}

/** A person's place in the community, worked out once for everyone so each recap doesn't count the whole chain again. */
export interface YearRecapStanding {
  builders: number;
  topPercent: number;
}

const OWNERS_PER_QUERY = 5_000;

@singleton()
export class YearRecapService {
  constructor(
    private readonly audienceRepository: YearRecapAudienceRepository,
    private readonly activityRepository: YearRecapActivityRepository,
    private readonly gpuFormattingService: GpuFormattingService
  ) {}

  /** Everyone in good standing who created a deployment in the window, the most active first. */
  async findBuilders(window: YearRecapWindow): Promise<YearRecapBuilder[]> {
    const range = await this.activityRepository.findHeightRange(window);
    if (!range) return [];

    const wallets = await this.audienceRepository.findBuilderWallets();
    const deploymentsByOwner = new Map<string, number>();

    for (let offset = 0; offset < wallets.length; offset += OWNERS_PER_QUERY) {
      const owners = wallets.slice(offset, offset + OWNERS_PER_QUERY).map(wallet => wallet.address);
      for (const { owner, deployments } of await this.activityRepository.countDeploymentsPerOwner(owners, range)) {
        deploymentsByOwner.set(owner, deployments);
      }
    }

    const topPercentOf = rankAmong([...deploymentsByOwner.values()]);

    return wallets
      .flatMap(wallet => {
        const deployments = deploymentsByOwner.get(wallet.address);

        return deployments ? [{ ...wallet, deployments, topPercent: topPercentOf(deployments) }] : [];
      })
      .sort((a, b) => b.deployments - a.deployments);
  }

  /** Answers nothing for someone who created no deployment in the window, since there is no year to recap. */
  async viewFor(input: {
    user: Pick<UserOutput, "username" | "createdAt">;
    address: string;
    window: YearRecapWindow;
    standing: YearRecapStanding;
  }): Promise<YearRecapView | undefined> {
    const activity = await this.#activityOf(input.address, input.window);
    if (!activity || activity.deployments === 0) return undefined;

    return buildYearRecapView({
      window: input.window,
      user: { name: input.user.username, memberSince: input.user.createdAt },
      activity: this.#withGpuDisplayNames(activity),
      community: input.standing
    });
  }

  async #activityOf(address: string, window: YearRecapWindow): Promise<YearRecapActivity | undefined> {
    const range = await this.activityRepository.findHeightRange(window);
    if (!range) return undefined;

    const [deploymentsPerDay, bids, leases] = await Promise.all([
      this.activityRepository.countDeploymentsPerDay(address, range),
      this.activityRepository.countBids(address, range),
      this.activityRepository.findLeases(address, range)
    ]);

    return summarizeYearActivity({ window, deploymentsPerDay, bids, leases });
  }

  /** Two raw names can share a display name, which then keeps the better of their ranks. */
  #withGpuDisplayNames(activity: YearRecapActivity): YearRecapActivity {
    const gpu = activity.leases?.gpu;
    if (!activity.leases || !gpu) return activity;

    const models = [...new Set(gpu.models.map(model => this.gpuFormattingService.formatModelName(modelNameOf(model))))];

    return { ...activity, leases: { ...activity.leases, gpu: { ...gpu, models } } };
  }
}

/** A resource that asks for GPU memory or an interface stores them after the model, as in `h100/ram/80Gi`. */
function modelNameOf(gpuModel: string): string {
  return gpuModel.split("/")[0];
}
