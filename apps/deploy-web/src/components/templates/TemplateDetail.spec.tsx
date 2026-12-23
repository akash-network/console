import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { ApiTemplate } from "@src/types";
import { DEPENDENCIES, TemplateDetail } from "./TemplateDetail";

import { fireEvent, render, screen } from "@testing-library/react";
import { ComponentMock, MockComponents } from "@tests/unit/mocks";

const H100_SDL = `
version: "2.0"
services:
  llm:
    image: vllm/vllm-openai
    expose:
      - port: 8000
        to:
          - global: true
profiles:
  compute:
    llm:
      resources:
        cpu:
          units: 8
        memory:
          size: 64Gi
        storage:
          size: 100Gi
        gpu:
          units: 1
          attributes:
            vendor:
              nvidia:
                - model: h100
  placement:
    dcloud:
      pricing:
        llm:
          denom: uact
          amount: 1000
deployment:
  llm:
    dcloud:
      profile: llm
      count: 1
`;

describe(TemplateDetail.name, () => {
  it("shows the template's name without repeating the summary its README already opens with", () => {
    setup({});

    expect(screen.getByRole("heading", { level: 1, name: "ComfyUI" })).toBeInTheDocument();
    expect(screen.queryByText("The most powerful and modular stable diffusion GUI.")).not.toBeInTheDocument();
  });

  it("deploys the template through Configure", () => {
    setup({});

    expect(screen.getByRole("link", { name: "Deploy template" })).toHaveAttribute(
      "href",
      "/new-deployment/configure?templateId=akash-network-awesome-akash-comfyui"
    );
  });

  it("carries the reservation the page was opened with into Configure", () => {
    setup({ reservation: "r1", isReservationsEnabled: true });

    expect(screen.getByRole("link", { name: "Deploy template" })).toHaveAttribute(
      "href",
      "/new-deployment/configure?templateId=akash-network-awesome-akash-comfyui&reservation=r1"
    );
  });

  it("leaves the deploy link as it is with the reservations flag off", () => {
    setup({ reservation: "r1", isReservationsEnabled: false });

    expect(screen.getByRole("link", { name: "Deploy template" })).toHaveAttribute(
      "href",
      "/new-deployment/configure?templateId=akash-network-awesome-akash-comfyui"
    );
  });

  it("sends a visitor who deploys to sign in and on to Configure with the template", () => {
    setup({ isSignedIn: false });

    expect(screen.getByRole("link", { name: "Deploy template" })).toHaveAttribute(
      "href",
      "/login?tab=login&returnTo=%2Fnew-deployment%2Fconfigure%3FtemplateId%3Dakash-network-awesome-akash-comfyui"
    );
  });

  it("forks the template into template mode, starting from its SDL, name and summary", () => {
    const { saveAsTemplate } = setup({ isMarketplaceEnabled: true });

    fireEvent.click(screen.getByRole("button", { name: "Fork" }));

    expect(saveAsTemplate).toHaveBeenCalledExactlyOnceWith({
      sdl: "version: '2.0'",
      suggestedTitle: "ComfyUI",
      suggestedSummary: "The most powerful and modular stable diffusion GUI."
    });
  });

  it("cuts the suggested title and summary of a fork to what a template can keep", () => {
    const { saveAsTemplate } = setup({ isMarketplaceEnabled: true, template: { name: "n".repeat(81), summary: "s".repeat(201) } });

    fireEvent.click(screen.getByRole("button", { name: "Fork" }));

    expect(saveAsTemplate).toHaveBeenCalledExactlyOnceWith({ sdl: "version: '2.0'", suggestedTitle: "n".repeat(80), suggestedSummary: "s".repeat(200) });
  });

  it("forks a template that has no name or summary with nothing suggested", () => {
    const { saveAsTemplate } = setup({ isMarketplaceEnabled: true, template: { name: undefined, summary: undefined } });

    fireEvent.click(screen.getByRole("button", { name: "Fork" }));

    expect(saveAsTemplate).toHaveBeenCalledExactlyOnceWith({ sdl: "version: '2.0'", suggestedTitle: undefined, suggestedSummary: undefined });
  });

  it("sends a visitor who forks to sign in and back to the template", () => {
    setup({ isMarketplaceEnabled: true, isSignedIn: false });

    expect(screen.getByRole("link", { name: "Fork" })).toHaveAttribute("href", "/login?tab=login&returnTo=%2Ftemplates%2Fakash-network-awesome-akash-comfyui");
    expect(screen.queryByRole("button", { name: "Fork" })).not.toBeInTheDocument();
  });

  it("does not offer a fork while the marketplace is off", () => {
    setup({ isMarketplaceEnabled: false });

    expect(screen.queryByRole("button", { name: "Fork" })).not.toBeInTheDocument();
  });

  it.each([
    ["an SDL", { deploy: undefined }],
    ["an id", { id: undefined }]
  ])("does not offer a fork of a template without %s", (_missing, template) => {
    setup({ isMarketplaceEnabled: true, template });

    expect(screen.queryByRole("button", { name: "Fork" })).not.toBeInTheDocument();
  });

  it("goes back to the previous page when the user arrived from within Console", () => {
    const { router, clickAndReportPrevented } = setup({ hasInAppHistory: true });

    const wasPrevented = clickAndReportPrevented(screen.getByRole("link", { name: "Back to templates" }));

    expect(wasPrevented).toBe(true);
    expect(router.back).toHaveBeenCalled();
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"] as const)("leaves a click with %s to the browser, to open the gallery elsewhere", modifier => {
    const { router, clickAndReportPrevented } = setup({ hasInAppHistory: true });

    const wasPrevented = clickAndReportPrevented(screen.getByRole("link", { name: "Back to templates" }), { [modifier]: true });

    expect(wasPrevented).toBe(false);
    expect(router.back).not.toHaveBeenCalled();
  });

  it("follows the link to the gallery when the user landed on the template directly", () => {
    const { router, clickAndReportPrevented } = setup({ hasInAppHistory: false });
    const backLink = screen.getByRole("link", { name: "Back to templates" });

    const wasPrevented = clickAndReportPrevented(backLink);

    expect(wasPrevented).toBe(false);
    expect(backLink).toHaveAttribute("href", "/templates");
    expect(router.back).not.toHaveBeenCalled();
  });

  it("shows the template's documents, its SDL among them", () => {
    const { TemplateDocuments } = setup({});

    expect(TemplateDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ template: expect.objectContaining({ id: "akash-network-awesome-akash-comfyui" }), showsSdl: true }),
      {}
    );
  });

  it("describes what the template deploys as from its SDL", () => {
    const { TemplateDeploysAs } = setup({});

    expect(TemplateDeploysAs).toHaveBeenCalledWith({ sdl: "version: '2.0'" }, {});
  });

  it("explains what happens before deploying", () => {
    setup({});

    expect(screen.getByRole("region", { name: "Before you deploy" })).toBeInTheDocument();
  });

  it.each([
    { case: "a trial user on a template that needs a blocked gpu", isTrialing: true, deploy: H100_SDL, offers: true },
    { case: "a paying user", isTrialing: false, deploy: H100_SDL, offers: false },
    { case: "a template the trial can run", isTrialing: true, deploy: "version: '2.0'", offers: false }
  ])("offers the trial gpu alternatives only to $case: $offers", ({ isTrialing, deploy, offers }) => {
    const { BlockedGpuAlternatives } = setup({ template: { deploy }, isTrialing });

    expect(BlockedGpuAlternatives.mock.calls.map(call => call[0])).toEqual(
      offers
        ? [
            {
              templateId: "akash-network-awesome-akash-comfyui",
              placement: "template_detail",
              services: [expect.objectContaining({ image: "vllm/vllm-openai" })]
            }
          ]
        : []
    );
  });

  it.each([
    { case: "a template that needs any gpu", deploy: H100_SDL.replace("h100", "rtx3060ti"), offers: true },
    { case: "a template without a gpu", deploy: "version: '2.0'", offers: false }
  ])("offers the locked-gpu alternatives to a trial user on $case while every gpu is locked for the trial: $offers", ({ deploy, offers }) => {
    const { BlockedGpuAlternatives } = setup({ template: { deploy }, isTrialing: true, isTrialGpuDisabled: true });

    expect(BlockedGpuAlternatives.mock.calls.map(call => call[0])).toEqual(
      offers
        ? [
            {
              templateId: "akash-network-awesome-akash-comfyui",
              placement: "template_detail",
              isEveryGpuLocked: true,
              services: [expect.objectContaining({ profile: expect.objectContaining({ gpu: 1, gpuModels: [expect.objectContaining({ name: "rtx3060ti" })] }) })]
            }
          ]
        : []
    );
  });

  it("names the template as an Official one without a version for the page view event, with the marketplace on", () => {
    const { useTrackTemplateEvent } = setup({ isMarketplaceEnabled: true });

    expect(useTrackTemplateEvent).toHaveBeenLastCalledWith("template_page_viewed", {
      source: "official",
      templateId: "akash-network-awesome-akash-comfyui",
      templateVersion: null
    });
  });

  it("names nothing for the page view event while the marketplace is off", () => {
    const { useTrackTemplateEvent } = setup({ isMarketplaceEnabled: false });

    expect(useTrackTemplateEvent).toHaveBeenLastCalledWith("template_page_viewed", undefined);
  });

  function setup(input: {
    template?: Partial<ApiTemplate>;
    hasInAppHistory?: boolean;
    isTrialing?: boolean;
    isSignedIn?: boolean;
    isMarketplaceEnabled?: boolean;
    isTrialGpuDisabled?: boolean;
    reservation?: string;
    isReservationsEnabled?: boolean;
  }) {
    const template: ApiTemplate = {
      id: "akash-network-awesome-akash-comfyui",
      name: "ComfyUI",
      summary: "The most powerful and modular stable diffusion GUI.",
      readme: "# ComfyUI readme",
      deploy: "version: '2.0'",
      guide: "",
      githubUrl: "https://github.com/akash-network/awesome-akash/blob/9f6f799/comfyui",
      logoUrl: "https://example.com/comfyui.png",
      ...input.template
    };
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>();
    const TemplateDocuments = vi.fn(() => null);
    const TemplateDeploysAs = vi.fn(() => null);
    const BlockedGpuAlternatives = vi.fn(ComponentMock);
    const useFlag = vi.fn(
      (flag: string) =>
        (flag === "template_marketplace" && !!input.isMarketplaceEnabled) ||
        (flag === "trial_gpu_disabled" && !!input.isTrialGpuDisabled) ||
        (flag === "reservations" && !!input.isReservationsEnabled)
    );
    const useTrackTemplateEvent = vi.fn<typeof DEPENDENCIES.useTrackTemplateEvent>();
    const saveAsTemplate = vi.fn();
    const useSaveAsTemplate: typeof DEPENDENCIES.useSaveAsTemplate = () => saveAsTemplate;
    const useWallet: typeof DEPENDENCIES.useWallet = () => mock<ReturnType<typeof DEPENDENCIES.useWallet>>({ isTrialing: input.isTrialing ?? false });
    const useServices: typeof DEPENDENCIES.useServices = () =>
      mock<ReturnType<typeof DEPENDENCIES.useServices>>({
        publicConfig: { NEXT_PUBLIC_MANAGED_WALLET_TRIAL_BLOCKED_GPU_MODELS: ["nvidia/h100"] }
      });

    const dependencies = MockComponents(DEPENDENCIES, {
      useRouter: () => router,
      useSearchParams: () =>
        new URLSearchParams(input.reservation ? { reservation: input.reservation } : {}) as unknown as ReturnType<typeof DEPENDENCIES.useSearchParams>,
      useHasInAppHistory: () => input.hasInAppHistory ?? false,
      useUser: () =>
        mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user: input.isSignedIn === false ? undefined : { userId: "auth0|ada" }, isLoading: false }),
      useWallet,
      useFlag,
      useServices,
      useSaveAsTemplate,
      useTrackTemplateEvent,
      TemplateDocuments,
      TemplateDeploysAs,
      BlockedGpuAlternatives
    });

    const { container } = render(<TemplateDetail template={template} dependencies={dependencies} />);

    const clickAndReportPrevented = (element: HTMLElement, init?: MouseEventInit) => {
      let wasPrevented = false;
      const recordAndStopNavigation = (event: Event) => {
        wasPrevented = event.defaultPrevented;
        event.preventDefault();
      };
      container.addEventListener("click", recordAndStopNavigation);
      fireEvent.click(element, init);
      container.removeEventListener("click", recordAndStopNavigation);
      return wasPrevented;
    };

    return {
      container,
      router,
      TemplateDocuments,
      TemplateDeploysAs,
      BlockedGpuAlternatives,
      useFlag,
      useTrackTemplateEvent,
      saveAsTemplate,
      clickAndReportPrevented
    };
  }
});
