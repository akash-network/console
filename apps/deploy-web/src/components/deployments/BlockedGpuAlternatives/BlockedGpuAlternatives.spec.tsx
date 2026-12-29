import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { RunnableModel } from "@src/components/onboarding-picker/onboarding-catalog/onboarding-catalog";
import { GPU_MODEL_SLOT } from "@src/components/onboarding-picker/onboarding-catalog/onboarding-catalog";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { ServiceType } from "@src/types";
import { UrlService } from "@src/utils/urlUtils";
import { BlockedGpuAlternatives, DEPENDENCIES } from "./BlockedGpuAlternatives";

import { fireEvent, render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

const LLAMA_70B_TEMPLATE_ID = "akash-network-awesome-akash-Llama-3.3-70B";

const COMFYUI_TEMPLATE_ID = "akash-network-awesome-akash-comfyui";

const [GEMMA, FASTER_WHISPER] = GPU_MODEL_SLOT.candidates;

const RUNNABLE_MODELS: RunnableModel[] = [
  { template: GEMMA, freeUnits: 8 },
  { template: FASTER_WHISPER, freeUnits: 2 }
];

describe(BlockedGpuAlternatives.name, () => {
  it("offers AkashML first, then a smaller model, then credits for an LLM template AkashML hosts", () => {
    setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: RUNNABLE_MODELS });

    expect(listOptionTitles()).toEqual(["Run Llama 3.3 70B on AkashML", "Try a smaller model", "Add credits"]);
    expect(screen.getByRole("link", { name: /Open AkashML/ })).toHaveClass("bg-primary");
    expect(screen.getByRole("button", { name: "Deploy Gemma 3 4B" })).not.toHaveClass("bg-primary");
    expect(screen.getByText("Gemma 3 4B fits your trial. NVIDIA V100 · 8 free right now.")).toBeInTheDocument();
  });

  it("offers a smaller model first, then credits, for a template AkashML has no equivalent for", () => {
    setup({ templateId: COMFYUI_TEMPLATE_ID, models: RUNNABLE_MODELS });

    expect(listOptionTitles()).toEqual(["Try a smaller model", "Add credits"]);
    expect(screen.queryByRole("link", { name: /Open AkashML/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy Gemma 3 4B" })).toHaveClass("bg-primary");
  });

  it("leaves the smaller model out while no trial gpu is free", () => {
    setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: [] });

    expect(listOptionTitles()).toEqual(["Run Llama 3.3 70B on AkashML", "Add credits"]);
  });

  it("leaves the smaller model out when the balance does not cover the deposit to start it", () => {
    setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: RUNNABLE_MODELS, coversOpeningDeposit: false });

    expect(listOptionTitles()).toEqual(["Run Llama 3.3 70B on AkashML", "Add credits"]);
  });

  it("makes credits the main action when nothing else fits", () => {
    setup({ templateId: COMFYUI_TEMPLATE_ID, models: [] });

    expect(listOptionTitles()).toEqual(["Add credits"]);
    expect(screen.getByRole("button", { name: "Add credits" })).toHaveClass("bg-primary");
  });

  it("opens the matching AkashML model in a new tab, tagged with the placement", () => {
    setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: [], placement: "template_detail" });

    const link = screen.getByRole("link", { name: /Open AkashML/ });
    expect(link).toHaveAttribute(
      "href",
      "https://akashml.com/models/llama-3-3-70b?utm_source=akash-console&utm_medium=template_detail&utm_campaign=trial-gpu-block"
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener");
  });

  it("tracks the AkashML click as both an AkashML link click and a trial gpu alternative", () => {
    const { analyticsService } = setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: [] });

    fireEvent.click(screen.getByRole("link", { name: /Open AkashML/ }));

    expect(analyticsService.track.mock.calls).toEqual([
      ["trial_gpu_alternative_click", { category: "onboarding", option: "akashml", placement: "configure", templateId: LLAMA_70B_TEMPLATE_ID }],
      ["akashml_link_click", { category: "onboarding", placement: "configure", templateId: LLAMA_70B_TEMPLATE_ID }]
    ]);
  });

  it("deploys the smaller model in one click through the auto deploy flow", () => {
    const { analyticsService, push, markAutoDeployStart } = setup({ templateId: COMFYUI_TEMPLATE_ID, models: RUNNABLE_MODELS });

    fireEvent.click(screen.getByRole("button", { name: "Deploy Gemma 3 4B" }));

    expect(analyticsService.track).toHaveBeenCalledWith("trial_gpu_alternative_click", {
      category: "onboarding",
      option: "smaller_model",
      placement: "configure",
      templateId: COMFYUI_TEMPLATE_ID
    });
    expect(analyticsService.flush).toHaveBeenCalled();
    expect(markAutoDeployStart).toHaveBeenCalledWith("gemma-3-4b-v100");
    expect(push).toHaveBeenCalledWith("/new-deployment/configure?templateId=gemma-3-4b-v100&sdl-strategy=default&bid-strategy=auto");
  });

  it("opens the add credits sheet for the gpu block", () => {
    const { analyticsService, openAddCredits } = setup({ templateId: COMFYUI_TEMPLATE_ID, models: [] });

    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(analyticsService.track).toHaveBeenCalledWith("trial_gpu_alternative_click", {
      category: "onboarding",
      option: "add_credits",
      placement: "configure",
      templateId: COMFYUI_TEMPLATE_ID
    });
    expect(openAddCredits).toHaveBeenCalledWith({
      initialTab: "purchase",
      description: "Add credits to rent high-end GPUs, along with longer runtimes and the full Console.",
      context: "trial_gpu_block",
      suggestFirstDeployment: false
    });
  });

  it("leads with credits, then AkashML, and leaves out smaller models while every gpu is locked for the trial", () => {
    setup({ templateId: LLAMA_70B_TEMPLATE_ID, models: RUNNABLE_MODELS, isEveryGpuLocked: true });

    expect(screen.getByRole("heading", { name: "GPUs aren't included in your free trial" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "You can still request bids to see which providers can run it. You add credits only when you deploy, so you know a GPU is available before you pay. Or run the model on AkashML."
      )
    ).toBeInTheDocument();
    expect(listOptionTitles()).toEqual(["Add credits to unlock GPUs", "Run Llama 3.3 70B on AkashML"]);
    expect(screen.getByRole("button", { name: "Add credits" })).toHaveClass("bg-primary");
  });

  it("leaves AkashML out of the locked summary for a template AkashML doesn't host", () => {
    setup({ templateId: COMFYUI_TEMPLATE_ID, models: RUNNABLE_MODELS, isEveryGpuLocked: true });

    expect(
      screen.getByText(
        "You can still request bids to see which providers can run it. You add credits only when you deploy, so you know a GPU is available before you pay."
      )
    ).toBeInTheDocument();
    expect(listOptionTitles()).toEqual(["Add credits to unlock GPUs"]);
  });

  it("opens the add credits sheet for the locked gpus while every gpu is locked for the trial", () => {
    const { openAddCredits } = setup({ templateId: COMFYUI_TEMPLATE_ID, models: [], isEveryGpuLocked: true });

    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(openAddCredits).toHaveBeenCalledWith({
      initialTab: "purchase",
      description: "GPUs aren't included in your free trial. Add credits to rent any GPU, along with longer runtimes and the full Console.",
      context: "trial_gpu_locked",
      suggestFirstDeployment: false,
      trialGpu: { hourlyPriceUsd: undefined, isGpuOnlyPrice: true }
    });
  });

  it("opens the add credits sheet with the price of the gpus the locked deployment asks for", () => {
    const services = [mock<ServiceType>()];
    const { openAddCredits, useGpuHourlyPriceEstimate } = setup({ models: [], isEveryGpuLocked: true, services, hourlyPriceUsd: 1.5 });

    fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

    expect(useGpuHourlyPriceEstimate).toHaveBeenCalledWith(services);
    expect(openAddCredits).toHaveBeenCalledWith(expect.objectContaining({ trialGpu: { hourlyPriceUsd: 1.5, isGpuOnlyPrice: true } }));
  });

  it("asks for no price while only high-end gpus are blocked for the trial", () => {
    const { useGpuHourlyPriceEstimate } = setup({ models: [], services: [mock<ServiceType>()] });

    expect(useGpuHourlyPriceEstimate).toHaveBeenCalledWith(undefined);
  });

  describe("when no provider can host the configuration", () => {
    const UNHOSTABLE_SUMMARY =
      "No provider can host this configuration right now, so credits alone won't get it running. Change the configuration or request this hardware first.";

    it("says so and leads with requesting the hardware while every gpu is locked for the trial", () => {
      setup({ models: [], isEveryGpuLocked: true, isUnhostable: true });

      expect(screen.getByText(UNHOSTABLE_SUMMARY)).toBeInTheDocument();
      expect(screen.queryByText(/You can still request bids/)).not.toBeInTheDocument();
      expect(listOptionTitles()).toEqual(["Request this hardware", "Add credits to unlock GPUs"]);
      expect(screen.getByRole("button", { name: "Request hardware" })).toHaveClass("bg-primary");
      expect(screen.getByRole("button", { name: "Add credits" })).not.toHaveClass("bg-primary");
    });

    it("says so ahead of the other options while only high-end gpus are blocked for the trial", () => {
      setup({ templateId: COMFYUI_TEMPLATE_ID, models: RUNNABLE_MODELS, isUnhostable: true });

      expect(screen.getByText(UNHOSTABLE_SUMMARY)).toBeInTheDocument();
      expect(listOptionTitles()).toEqual(["Request this hardware", "Try a smaller model", "Add credits"]);
    });

    it("requests the hardware and tracks the choice", () => {
      const { analyticsService, onRequestHardware } = setup({ templateId: COMFYUI_TEMPLATE_ID, models: [], isEveryGpuLocked: true, isUnhostable: true });

      fireEvent.click(screen.getByRole("button", { name: "Request hardware" }));

      expect(onRequestHardware).toHaveBeenCalledOnce();
      expect(analyticsService.track).toHaveBeenCalledWith("trial_gpu_alternative_click", {
        category: "onboarding",
        option: "request_hardware",
        placement: "configure",
        templateId: COMFYUI_TEMPLATE_ID,
        isUnhostable: true
      });
    });

    it.each([true, false])("still lets the user add credits, and has the sheet say so, with every gpu locked: %s", isEveryGpuLocked => {
      const { analyticsService, openAddCredits } = setup({ models: [], isEveryGpuLocked, isUnhostable: true });

      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

      expect(openAddCredits).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ isUnhostable: true }));
      expect(analyticsService.track).toHaveBeenCalledWith(
        "trial_gpu_alternative_click",
        expect.objectContaining({ option: "add_credits", isUnhostable: true })
      );
    });
  });

  function listOptionTitles() {
    return screen.getAllByRole("listitem").map(item => item.querySelector("p")?.textContent);
  }

  function setup(input: {
    templateId?: string;
    models: RunnableModel[];
    coversOpeningDeposit?: boolean;
    placement?: "configure" | "template_detail";
    isEveryGpuLocked?: boolean;
    services?: ServiceType[];
    hourlyPriceUsd?: number;
    isUnhostable?: boolean;
  }) {
    const onRequestHardware = vi.fn();
    const useGpuHourlyPriceEstimate = vi.fn(() => input.hourlyPriceUsd);
    const analyticsService = mock<AnalyticsService>();
    const push = vi.fn();
    const openAddCredits = vi.fn();
    const markAutoDeployStart = vi.fn();
    const useServices: typeof DEPENDENCIES.useServices = () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService, urlService: UrlService });
    const useRouter: typeof DEPENDENCIES.useRouter = () => mock<AppRouterInstance>({ push });

    render(
      <BlockedGpuAlternatives
        templateId={input.templateId}
        placement={input.placement ?? "configure"}
        isEveryGpuLocked={input.isEveryGpuLocked}
        services={input.services}
        isUnhostable={input.isUnhostable}
        onRequestHardware={onRequestHardware}
        dependencies={MockComponents(DEPENDENCIES, {
          useServices,
          useRouter,
          useAddCredits: () => openAddCredits,
          useCoversOpeningDeposit: () => input.coversOpeningDeposit ?? true,
          useTrialRunnableModels: () => ({ models: input.models, isChecking: false, hasCheckFailed: false }),
          useMarkAutoDeployStart: () => markAutoDeployStart,
          useGpuHourlyPriceEstimate
        })}
      />
    );

    return { analyticsService, push, openAddCredits, markAutoDeployStart, useGpuHourlyPriceEstimate, onRequestHardware };
  }
});
