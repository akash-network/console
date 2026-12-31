import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OnlineClusterRow, ProviderStateRepository } from "@src/repositories/provider-state/provider-state.repository";
import type { GpuInfo, NodeState } from "@src/types/inventory";
import { GpuNodesController } from "./gpu-nodes.controller";

describe(GpuNodesController.name, () => {
  it("answers each node with allocatable gpus together with its provider", async () => {
    const h100: GpuInfo = { vendor: "nvidia", name: "h100", modelId: "2330", interface: "sxm5", memorySize: "80Gi" };
    const { controller } = setup({
      providers: [
        {
          owner: "akash1gpu",
          hostUri: "https://gpu:8443",
          cluster: { nodes: [createNode({ name: "gpu-node", gpu: [8, 3], info: [h100] }), createNode({ name: "cpu-node", gpu: [0, 0] })] }
        }
      ]
    });

    const response = await controller.getGpuNodes({ graceMinutes: 0 });

    expect(response).toEqual({
      data: [{ owner: "akash1gpu", hostUri: "https://gpu:8443", name: "gpu-node", gpuAllocatable: 8, gpuAllocated: 3, gpus: [h100] }]
    });
  });

  it("leaves out a node that declares unlimited gpus", async () => {
    const { controller } = setup({
      providers: [{ owner: "akash1a", hostUri: "https://a:8443", cluster: { nodes: [createNode({ name: "n", gpu: [-1, 0] })] } }]
    });

    const response = await controller.getGpuNodes({ graceMinutes: 0 });

    expect(response.data).toEqual([]);
  });

  it("asks only for providers audited by one of the requested auditors within the requested grace", async () => {
    const { controller, repository } = setup({ providers: [] });

    await controller.getGpuNodes({ signedBy: ["akash1auditor"], graceMinutes: 180 });

    expect(repository.findCurrentClustersByHost).toHaveBeenCalledWith({ auditedByAnyOf: ["akash1auditor"], graceMinutes: 180 });
  });

  function setup(input: { providers: OnlineClusterRow[] }) {
    const repository = mock<ProviderStateRepository>();
    repository.findCurrentClustersByHost.mockResolvedValue(input.providers);
    const controller = new GpuNodesController(repository);
    return { controller, repository };
  }

  function createNode(input: { name: string; gpu: [number, number]; info?: GpuInfo[] }): NodeState {
    return {
      name: input.name,
      cpu: { allocatable: 0, allocated: 0 },
      memory: { allocatable: 0, allocated: 0 },
      ephemeralStorage: { allocatable: 0, allocated: 0 },
      gpu: { quantity: { allocatable: input.gpu[0], allocated: input.gpu[1] }, info: input.info ?? [] },
      storageClasses: [],
      cpus: []
    };
  }
});
