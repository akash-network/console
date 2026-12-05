import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { DeploymentDto } from "@src/types/deployment";
import type { DEPENDENCIES, DeploymentSpecLayout } from "./DeploymentSpecSummary";
import { DeploymentSpecSummary } from "./DeploymentSpecSummary";

import { render, screen } from "@testing-library/react";

describe("DeploymentSpecSummary", () => {
  it("summarises vCPU, memory and storage", () => {
    setup({ cpuAmount: 4, memoryAmount: 16_000_000_000, storageAmount: 40_000_000_000 });

    expect(screen.getByLabelText("vCPU")).toHaveTextContent("4");
    expect(screen.getByLabelText("Memory")).toHaveTextContent("16 GB");
    expect(screen.getByLabelText("Storage")).toHaveTextContent("40 GB");
  });

  it("names the GPU model alongside how many were asked for", () => {
    setup({
      gpuAmount: 1,
      groups: [
        { group_spec: { resources: [{ resource: { gpu: { attributes: [{ key: "vendor/nvidia/model/h100", value: "true" }] } } }] } }
      ] as DeploymentDto["groups"]
    });

    expect(screen.getByLabelText("GPU")).toHaveTextContent("1× H100");
  });

  it("keeps a truncated GPU model list readable on hover", () => {
    setup({
      gpuAmount: 2,
      groups: [
        {
          group_spec: {
            resources: [
              { resource: { gpu: { attributes: [{ key: "vendor/nvidia/model/h100", value: "true" }] } } },
              { resource: { gpu: { attributes: [{ key: "vendor/nvidia/model/a100", value: "true" }] } } }
            ]
          }
        }
      ] as DeploymentDto["groups"],
      layout: "columns"
    });

    expect(screen.getByText("GPU: 2× H100 / A100")).toBeInTheDocument();
  });

  it("omits the GPU entry for a deployment without one", () => {
    setup({ gpuAmount: 0 });

    expect(screen.queryByLabelText("GPU")).not.toBeInTheDocument();
  });

  function setup({ layout, ...deployment }: Partial<DeploymentDto> & { layout?: DeploymentSpecLayout }) {
    const CustomTooltip = vi.fn<typeof DEPENDENCIES.CustomTooltip>(({ title, children }) => (
      <>
        <span>{title}</span>
        {children}
      </>
    ));

    render(
      <DeploymentSpecSummary
        layout={layout}
        deployment={mock<DeploymentDto>({ cpuAmount: 1, memoryAmount: 1, storageAmount: 1, gpuAmount: 0, groups: [], ...deployment })}
        dependencies={{ CustomTooltip }}
      />
    );

    return { ...deployment, CustomTooltip };
  }
});
