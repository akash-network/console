import type { PropsWithChildren } from "react";
import { FormProvider, useForm } from "react-hook-form";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { SdlBuilderFormValuesType } from "@src/types";
import { defaultServiceWithPlacement } from "@src/utils/sdl/data";
import { UnhostableConfigurationProvider } from "../../UnhostableConfigurationProvider/UnhostableConfigurationProvider";
import { DEPENDENCIES, TrialGpuBlockHint } from "./TrialGpuBlockHint";

import { render } from "@testing-library/react";
import { ComponentMock, MockComponents } from "@tests/unit/mocks";

const BLOCKED_GPU_MODELS = ["nvidia/h100", "nvidia/a100"];

describe(TrialGpuBlockHint.name, () => {
  it("offers the alternatives for the configured template once the deployment asks for a gpu the trial blocks", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "h100", templateId: "akash-network-awesome-akash-Llama-3.3-70B" });

    expect(BlockedGpuAlternatives).toHaveBeenCalledWith(
      { templateId: "akash-network-awesome-akash-Llama-3.3-70B", placement: "configure", services: expect.any(Array) },
      expect.anything()
    );
  });

  it("offers the alternatives without a template for a deployment that started from its own sdl", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "a100" });

    expect(BlockedGpuAlternatives).toHaveBeenCalledWith({ templateId: undefined, placement: "configure", services: expect.any(Array) }, expect.anything());
  });

  it("offers the alternatives without a template before the router has its search params", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "h100", isRouterReady: false });

    expect(BlockedGpuAlternatives).toHaveBeenCalledWith({ templateId: undefined, placement: "configure", services: expect.any(Array) }, expect.anything());
  });

  it("stays out of the way of a gpu the trial can use", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "v100", templateId: "gemma-3-4b-v100" });

    expect(BlockedGpuAlternatives).not.toHaveBeenCalled();
  });

  it("stays out of the way of a deployment with no gpu", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "h100", hasGpu: false });

    expect(BlockedGpuAlternatives).not.toHaveBeenCalled();
  });

  it("offers the locked-gpu alternatives for any gpu while every gpu is locked for the trial", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "v100", templateId: "gemma-3-4b-v100", isGpuLocked: true });

    expect(BlockedGpuAlternatives).toHaveBeenCalledWith(
      { templateId: "gemma-3-4b-v100", placement: "configure", isEveryGpuLocked: true, services: expect.any(Array) },
      expect.anything()
    );
  });

  it("hands the alternatives the gpus the deployment asks for, so they can be priced", () => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "v100", isGpuLocked: true });

    expect(BlockedGpuAlternatives.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        services: [expect.objectContaining({ profile: expect.objectContaining({ gpuModels: [{ vendor: "nvidia", name: "v100" }] }) })]
      })
    );
  });

  it("tells the alternatives that no provider can host the configuration and how to request its hardware", () => {
    const onRequestHardware = vi.fn();
    const { BlockedGpuAlternatives } = setup({ gpuModel: "h100", isGpuLocked: true, isUnhostable: true, onRequestHardware });

    expect(BlockedGpuAlternatives.mock.lastCall?.[0]).toMatchObject({ isUnhostable: true, onRequestHardware });
  });

  it.each([
    { case: "no gpu", hasGpu: false, gpuCount: 1 },
    { case: "a gpu count of zero", hasGpu: true, gpuCount: 0 }
  ])("stays out of the way of a deployment with $case while every gpu is locked for the trial", ({ hasGpu, gpuCount }) => {
    const { BlockedGpuAlternatives } = setup({ gpuModel: "h100", hasGpu, gpuCount, isGpuLocked: true });

    expect(BlockedGpuAlternatives).not.toHaveBeenCalled();
  });

  function setup(input: {
    gpuModel: string;
    hasGpu?: boolean;
    gpuCount?: number;
    templateId?: string;
    isRouterReady?: boolean;
    isGpuLocked?: boolean;
    isUnhostable?: boolean;
    onRequestHardware?: () => void;
  }) {
    const base = defaultServiceWithPlacement();
    const service = base.services[0];
    const values: SdlBuilderFormValuesType = {
      placements: base.placements,
      services: [
        {
          ...service,
          profile: { ...service.profile, hasGpu: input.hasGpu ?? true, gpu: input.gpuCount ?? 1, gpuModels: [{ vendor: "nvidia", name: input.gpuModel }] }
        }
      ],
      endpoints: []
    };
    const BlockedGpuAlternatives = vi.fn(ComponentMock);
    const useServices: typeof DEPENDENCIES.useServices = () =>
      mock<ReturnType<typeof DEPENDENCIES.useServices>>({
        publicConfig: mock<ReturnType<typeof DEPENDENCIES.useServices>["publicConfig"]>({
          NEXT_PUBLIC_MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: BLOCKED_GPU_MODELS
        })
      });
    const useSearchParams: typeof DEPENDENCIES.useSearchParams = () =>
      (input.isRouterReady === false ? null : new URLSearchParams(input.templateId ? { templateId: input.templateId } : {})) as ReadonlyURLSearchParams;
    const dependencies = MockComponents(DEPENDENCIES, { BlockedGpuAlternatives, useServices, useSearchParams });
    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values });
      return (
        <UnhostableConfigurationProvider value={{ isUnhostable: input.isUnhostable ?? false, onRequestHardware: input.onRequestHardware ?? vi.fn() }}>
          <FormProvider {...form}>{children}</FormProvider>
        </UnhostableConfigurationProvider>
      );
    };
    render(<TrialGpuBlockHint isGpuLocked={input.isGpuLocked} dependencies={dependencies} />, { wrapper: Wrapper });

    return { BlockedGpuAlternatives };
  }
});
