import { singleton } from "tsyringe";

import { Protected } from "@src/auth/services/auth.service";
import type {
  DeploymentFailoverMovesResponse,
  DeploymentFailoverResponse,
  UpdateDeploymentFailoverRequest
} from "@src/failover/http-schemas/deployment-failover.schema";
import { DeploymentFailoverService } from "@src/failover/services/deployment-failover/deployment-failover.service";
import { FailoverMovesService } from "@src/failover/services/failover-moves/failover-moves.service";

@singleton()
export class DeploymentFailoverController {
  constructor(
    private readonly deploymentFailoverService: DeploymentFailoverService,
    private readonly failoverMovesService: FailoverMovesService
  ) {}

  @Protected([{ action: "read", subject: "DeploymentSetting" }])
  async get(dseq: string): Promise<DeploymentFailoverResponse> {
    return { data: await this.deploymentFailoverService.get(dseq) };
  }

  @Protected([{ action: "update", subject: "DeploymentSetting" }])
  async update(dseq: string, { isEnabled }: UpdateDeploymentFailoverRequest["data"]): Promise<DeploymentFailoverResponse> {
    return { data: await this.deploymentFailoverService.update(dseq, isEnabled) };
  }

  @Protected([{ action: "read", subject: "DeploymentSetting" }])
  async listMoves(dseq: string): Promise<DeploymentFailoverMovesResponse> {
    return { data: await this.failoverMovesService.list(dseq) };
  }

  @Protected([{ action: "update", subject: "DeploymentSetting" }])
  async moveWithoutData(dseq: string): Promise<DeploymentFailoverMovesResponse> {
    return { data: await this.failoverMovesService.moveWithoutData(dseq) };
  }
}
