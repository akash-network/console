import type { PropsWithChildren, ReactNode } from "react";
import type { FieldErrors, FieldValues, UseFormReturn } from "react-hook-form";
import { FormProvider, useForm } from "react-hook-form";
import { Button, Snackbar } from "@akashnetwork/ui/components";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { ServiceType } from "@src/types";
import type { GpuVendor, TrialGpuAvailability } from "@src/types/gpu";
import { resolveSdlSecrets } from "@src/utils/sdl/sdlSecrets";
import type { TrialResourceLimit } from "../ConfigurationPane/HardwareSection/trialResourceLimit/trialResourceLimit";
import type { DeploymentFlow, DeploymentFlowActions } from "../useDeploymentFlow/useDeploymentFlow";
import type { DEPENDENCIES } from "./useRequestQuotes";
import { useRequestQuotes } from "./useRequestQuotes";

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";

const GENERATED_SDL = 'version: "2.0" # generated';

describe(useRequestQuotes.name, () => {
  it("requests quotes with the SDL generated from the submitted form values", async () => {
    const { requestQuotes, submit, enqueueSnackbar } = setup({});

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {} });
    expect(enqueueSnackbar).not.toHaveBeenCalled();
  });

  it("skips provider preflight for ordinary placements", async () => {
    const { submit, checkProviders, requestQuotes } = setup({ placements: [{ id: "p1", name: "west" }] });
    await submit();
    expect(checkProviders).not.toHaveBeenCalled();
    expect(requestQuotes).toHaveBeenCalledOnce();
  });

  it("checks every placement when one needs verification and allows a retry", async () => {
    const { submit, setFormValue, formValues, checkProviders, requestQuotes, enqueueSnackbar } = setup({
      placements: [
        { id: "p1", name: "west" },
        { id: "p2", name: "east" }
      ]
    });
    setFormValue("placements.1.verification", { minTier: 2 });
    checkProviders.mockResolvedValueOnce(["east"]);
    await submit();
    expect(checkProviders).toHaveBeenCalledWith({ sdl: GENERATED_SDL, placements: formValues().placements });
    expect(requestQuotes).not.toHaveBeenCalled();
    expect(enqueueSnackbar).toHaveBeenCalledOnce();
    await submit();
    expect(checkProviders).toHaveBeenCalledTimes(2);
    expect(requestQuotes).toHaveBeenCalledOnce();
  });

  it("keeps the deployment unsubmitted after a failed provider lookup", async () => {
    const { submit, setFormValue, checkProviders, requestQuotes, enqueueSnackbar } = setup({ placements: [{ id: "p1", name: "west" }] });
    setFormValue("placements.0.verification", { minTier: 3 });
    checkProviders.mockRejectedValueOnce(new Error("unavailable"));
    await submit();
    expect(requestQuotes).not.toHaveBeenCalled();
    expect(enqueueSnackbar).toHaveBeenCalledOnce();
    await submit();
    expect(requestQuotes).toHaveBeenCalledOnce();
  });

  it("records what screening found for every placement when requesting quotes", async () => {
    const placements = [
      { id: "p1", name: "west", regions: ["na-us-west"] },
      { id: "p2", name: "east" }
    ];
    const { requestQuotes, submit, countScreenedProviders, countNotBiddingProviders } = setup({
      placements,
      screenedProviderCount: 4,
      notBiddingProviderCount: 3
    });

    await submit();

    expect(countScreenedProviders).toHaveBeenCalledWith(GENERATED_SDL, placements);
    expect(countNotBiddingProviders).toHaveBeenCalledWith(GENERATED_SDL, placements);
    expect(requestQuotes).toHaveBeenCalledWith(
      GENERATED_SDL,
      expect.objectContaining({ screening: { placementCount: 2, providerCount: 4, notBiddingProviderCount: 3 } })
    );
  });

  it("requests quotes under the name typed for the deployment", async () => {
    const { requestQuotes, submit } = setup({ deploymentName: "my-app" });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "my-app", secrets: {} });
  });

  it("blocks a trial deployment whose GPU resolves to a blocked selection and names the GPU choice to change", async () => {
    const { requestQuotes, submit, enqueueSnackbar } = setup({
      isRestricted: true,
      services: [{ title: "llm", profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "" }] } }]
    });

    await submit();

    expect(requestQuotes).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(screen.getByText(`Service "llm" asks for any NVIDIA GPU, which the free trial doesn't allow.`)).toBeInTheDocument();
  });

  it("lets a trial deployment on an allowed GPU model request quotes", async () => {
    const { requestQuotes, submit } = setup({
      isRestricted: true,
      services: [{ profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "t4" }] } }]
    });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {} });
  });

  it("applies no trial GPU guard for a user who is not on a trial", async () => {
    const { requestQuotes, submit } = setup({
      isRestricted: false,
      services: [{ profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "" }] } }]
    });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {} });
  });

  it("seals credentials in the generated SDL and hands the typed secret values to the flow", async () => {
    const { requestQuotes, submit, generateSdl } = setup({
      resolveSdlSecrets: () => ({ references: new Map(), values: { API_KEY: "hunter2" }, unresolved: [] })
    });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: { API_KEY: "hunter2" } });
    expect(generateSdl).toHaveBeenCalledWith(expect.anything(), { sealSecrets: true });
  });

  it("treats the redeploy source's secrets as held and names the source on the request", async () => {
    const resolveSdlSecretsSpy = vi.fn(() => ({ references: new Map(), values: {}, unresolved: [] }));
    const { requestQuotes, submit } = setup({
      resolveSdlSecrets: resolveSdlSecretsSpy,
      inheritedSecrets: { sourceDseq: "123", names: new Set(["API_KEY"]) }
    });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {}, inheritSecretsFrom: "123" });
    expect(resolveSdlSecretsSpy).toHaveBeenCalledWith(expect.anything(), { sealSecrets: true, heldNames: new Set(["API_KEY"]) });
  });

  it("refuses to request quotes while a secret still needs a value, naming the secret and its service", async () => {
    const { requestQuotes, submit, enqueueSnackbar } = setup({
      resolveSdlSecrets: () => ({
        references: new Map(),
        values: {},
        unresolved: [{ serviceTitle: "web", label: "API_KEY", name: "API_KEY", isKeptReference: false }]
      })
    });

    await submit();

    expect(requestQuotes).not.toHaveBeenCalled();
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(screen.getByText('Secret "API_KEY" in service "web" needs a value.')).toBeInTheDocument();
  });

  it("hands the validation errors to the caller when the form rejects the submit", async () => {
    const onInvalid = vi.fn();
    const { requestQuotes, submit } = setup({ onInvalid, rejectWith: { services: { 0: { image: { type: "manual", message: "Image is required" } } } } });

    await submit();

    expect(requestQuotes).not.toHaveBeenCalled();
    expect(onInvalid).toHaveBeenCalledWith(expect.objectContaining({ services: { 0: { image: expect.objectContaining({ message: "Image is required" }) } } }));
  });

  it("names the missing fields and their service when the form rejects the submit", async () => {
    const { submit, enqueueSnackbar } = setup({
      services: [{ title: "web", profile: {} }],
      rejectWith: { services: { 0: { image: { type: "manual", message: "Docker image name is required." } } } }
    });

    await submit();

    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { variant: "error" });
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(screen.getByText("Your deployment can't be submitted yet")).toBeInTheDocument();
    expect(screen.getByText("web: Docker image name is required.")).toBeInTheDocument();
  });

  it("surfaces SDL validation errors and does not request quotes when the spec is invalid", async () => {
    const { requestQuotes, submit, enqueueSnackbar } = setup({ validationErrors: ["/services/web/params/tee: missing required property 'gpu'"] });

    await submit();

    expect(requestQuotes).not.toHaveBeenCalled();
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { variant: "error" });
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(screen.getByText("Your deployment can't be submitted yet")).toBeInTheDocument();
    expect(screen.getByText("/services/web/params/tee: missing required property 'gpu'")).toBeInTheDocument();
  });

  it("blocks a trial deployment over the trial's size cap and says what it requests and what fits the trial", async () => {
    const { requestQuotes, submit, enqueueSnackbar } = setup({
      trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
      services: [{ count: 1, profile: { cpu: 16, ram: 64, ramUnit: "Gi" } }]
    });

    await submit();

    expect(requestQuotes).not.toHaveBeenCalled();
    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { variant: "error", persist: true });
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(
      screen.getByText("This deployment requests 16 vCPU and 64 GiB of memory. Free trial deployments are limited to 4 vCPU and 16 GiB of memory.")
    ).toBeInTheDocument();
  });

  describe("when the trial's size cap blocks the deployment", () => {
    const OVERSIZED = {
      trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
      services: [
        { count: 1, profile: { cpu: 8, ram: 8, ramUnit: "Gi" } },
        { count: 1, profile: { cpu: 0.1, ram: 512, ramUnit: "Mi" } }
      ]
    };

    it("fits the deployment to the trial in one click, so the next click requests quotes", async () => {
      const { submit, enqueueSnackbar, closeSnackbar, requestQuotes, analyticsService, formValues } = setup(OVERSIZED);
      enqueueSnackbar.mockReturnValueOnce("size-block");
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Fit to free trial" })));

      expect(formValues().services.map((service: ServiceType) => service.profile)).toEqual([
        expect.objectContaining({ cpu: 3.9, ram: 8, ramUnit: "Gi" }),
        expect.objectContaining({ cpu: 0.1, ram: 512, ramUnit: "Mi" })
      ]);
      expect(closeSnackbar).toHaveBeenCalledWith("size-block");
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_size_fitted", { category: "deployments" });
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_trial_gpu_switched", expect.anything());
      expect(enqueueSnackbar).toHaveBeenLastCalledWith(expect.anything(), { variant: "success" });
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("This deployment now requests 4 vCPU and 8.5 GiB of memory.")).toBeInTheDocument();

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("fits the services as they are at the click, keeping edits made while the block was on screen", async () => {
      const { submit, enqueueSnackbar, formValues, setFormValue } = setup({
        trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
        services: [{ count: 1, profile: { cpu: 16, ram: 4, ramUnit: "Gi" } }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      setFormValue("services.0.profile.ram", 32768);
      setFormValue("services.0.profile.ramUnit", "Mi");

      act(() => fireEvent.click(screen.getByRole("button", { name: "Fit to free trial" })));

      expect(formValues().services[0].profile).toEqual(expect.objectContaining({ cpu: 4, ram: 16, ramUnit: "Gi" }));
    });

    it("leaves services the user grew past any fit while the block was on screen as they are", async () => {
      const { submit, enqueueSnackbar, formValues, setFormValue, analyticsService } = setup({
        trialResourceLimit: { maxCpu: 1, maxMemoryGi: 16 },
        services: [{ count: 1, profile: { cpu: 2, ram: 1, ramUnit: "Gi" } }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      setFormValue("services.0.count", 20);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Fit to free trial" })));

      expect(formValues().services[0].profile).toEqual(expect.objectContaining({ cpu: 2, ram: 1, ramUnit: "Gi" }));
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_trial_size_fitted", expect.anything());
    });

    it("opens Add credits to deploy the size the user picked", async () => {
      const { submit, enqueueSnackbar, closeSnackbar, openAddCredits } = setup(OVERSIZED);
      enqueueSnackbar.mockReturnValueOnce("size-block");
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

      expect(openAddCredits).toHaveBeenCalledWith({
        initialTab: "purchase",
        description: "Add credits to deploy larger workloads, along with longer runtimes and the full Console.",
        context: "trial_size_limit",
        suggestFirstDeployment: false
      });
      expect(closeSnackbar).toHaveBeenCalledWith("size-block");
    });

    it("offers only Add credits when the deployment can't shrink enough to fit", async () => {
      const { submit, enqueueSnackbar } = setup({
        trialResourceLimit: { maxCpu: 1, maxMemoryGi: 16 },
        services: Array.from({ length: 11 }, () => ({ count: 1, profile: { cpu: 1, ram: 1, ramUnit: "Gi" } }))
      });
      await submit();

      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      expect(screen.queryByRole("button", { name: "Fit to free trial" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add credits" })).toBeInTheDocument();
    });

    it("keeps offering both while the deployment is blocked for another reason too", async () => {
      const { submit, enqueueSnackbar } = setup({ ...OVERSIZED, validationErrors: ["/services/web: invalid"] });
      await submit();

      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      expect(screen.getByText("/services/web: invalid")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Fit to free trial" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add credits" })).toBeInTheDocument();
    });
  });

  describe("when the trial excludes the deployment's GPU", () => {
    const AVAILABILITY = [
      { vendor: "nvidia", model: "p4", freeUnits: 2 },
      { vendor: "nvidia", model: "v100", freeUnits: 66 },
      { vendor: "nvidia", model: "rtx3060ti", freeUnits: 12 }
    ];
    const CATALOG = [{ name: "nvidia", models: [{ name: "rtx3060ti", displayName: "RTX 3060 Ti", memory: [], interface: [] }] }];
    const ONLY_EXCLUDED = {
      isRestricted: true,
      trialGpuAvailability: AVAILABILITY,
      gpuCatalog: CATALOG,
      services: [
        { title: "llm", profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "h100" }], cpu: 2, ram: 4, ramUnit: "Gi" } },
        { title: "web", profile: { cpu: 0.5, ram: 512, ramUnit: "Mi" } }
      ]
    };
    const ALSO_EXCLUDED = {
      ...ONLY_EXCLUDED,
      services: [
        {
          title: "llm",
          profile: {
            hasGpu: true,
            gpuModels: [
              { vendor: "nvidia", name: "h100" },
              { vendor: "nvidia", name: "t4" }
            ],
            cpu: 2,
            ram: 4,
            ramUnit: "Gi"
          }
        }
      ]
    };

    it("names the GPUs the trial covers that have free capacity, most free first", async () => {
      const { submit, enqueueSnackbar } = setup(ONLY_EXCLUDED);

      await submit();

      expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { variant: "error", persist: true });
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
        `Service "llm" asks for NVIDIA H100, which the free trial doesn't allow.`,
        "Free trial GPUs with free capacity right now: V100, RTX 3060 Ti, and P4."
      ]);
    });

    it("switches the service to the covered GPU with the most free capacity in one click, so the next click requests quotes", async () => {
      const { submit, enqueueSnackbar, closeSnackbar, requestQuotes, analyticsService, formValues } = setup(ONLY_EXCLUDED);
      enqueueSnackbar.mockReturnValueOnce("gpu-block");
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Switch to V100" })));

      expect(formValues().services.map((service: ServiceType) => service.profile)).toEqual([
        expect.objectContaining({ gpuModels: [{ vendor: "nvidia", name: "v100", memory: "", interface: "" }], cpu: 2, ram: 4, ramUnit: "Gi" }),
        expect.objectContaining({ cpu: 0.5, ram: 512, ramUnit: "Mi" })
      ]);
      expect(formValues().services[1].profile).not.toHaveProperty("gpuModels");
      expect(closeSnackbar).toHaveBeenCalledWith("gpu-block");
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_gpu_switched", {
        category: "deployments",
        excludedModels: ["nvidia/h100"],
        switchedTo: "nvidia/v100",
        isSizeFitted: false
      });
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_trial_size_fitted", expect.anything());
      expect(enqueueSnackbar).toHaveBeenLastCalledWith(expect.anything(), { variant: "success" });
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("Switched to V100")).toBeInTheDocument();
      expect(screen.getByText("It now uses only GPU models your trial allows.")).toBeInTheDocument();

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("names the GPU to switch to the way the GPU catalog displays it", async () => {
      const { submit, enqueueSnackbar, formValues } = setup({
        ...ONLY_EXCLUDED,
        trialGpuAvailability: [{ vendor: "nvidia", model: "rtx3060ti", freeUnits: 12 }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Switch to RTX 3060 Ti" })));

      expect(formValues().services[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "rtx3060ti", memory: "", interface: "" }]);
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("Switched to RTX 3060 Ti")).toBeInTheDocument();
    });

    it("switches a service that accepts any model of the vendor", async () => {
      const { submit, enqueueSnackbar, analyticsService, formValues } = setup({
        ...ONLY_EXCLUDED,
        services: [{ title: "llm", profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "" }] } }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Switch to V100" })));

      expect(formValues().services[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "v100", memory: "", interface: "" }]);
      expect(analyticsService.track).toHaveBeenCalledWith(
        "configure_trial_gpu_switched",
        expect.objectContaining({ excludedModels: ["nvidia/any"], switchedTo: "nvidia/v100" })
      );
    });

    it("removes the excluded GPUs in one click from a service that also accepts a covered one, so the next click requests quotes", async () => {
      const { submit, enqueueSnackbar, requestQuotes, analyticsService, formValues } = setup(ALSO_EXCLUDED);
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      expect(screen.queryByRole("button", { name: /Switch to/ })).not.toBeInTheDocument();

      act(() => fireEvent.click(screen.getByRole("button", { name: "Remove excluded GPUs" })));

      expect(formValues().services[0].profile).toEqual(
        expect.objectContaining({ gpuModels: [{ vendor: "nvidia", name: "t4" }], cpu: 2, ram: 4, ramUnit: "Gi" })
      );
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_gpu_switched", {
        category: "deployments",
        excludedModels: ["nvidia/h100"],
        isSizeFitted: false
      });
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("Removed excluded GPUs")).toBeInTheDocument();

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("still removes the excluded GPUs when the GPUs the trial covers can't be checked", async () => {
      const { submit, enqueueSnackbar, formValues } = setup({ ...ALSO_EXCLUDED, trialGpuAvailability: undefined });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Remove excluded GPUs" })));

      expect(formValues().services[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "t4" }]);
    });

    it("says the covered GPUs can't be checked and offers only Add credits when availability is unknown", async () => {
      const { submit, enqueueSnackbar } = setup({ ...ONLY_EXCLUDED, trialGpuAvailability: undefined });
      await submit();

      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      expect(screen.getByText("Couldn't check which GPUs your free trial covers right now. Choose another GPU model, or add credits.")).toBeInTheDocument();
      expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["Add credits"]);
    });

    it("says no covered GPU is free and offers only Add credits when none has free capacity", async () => {
      const { submit, enqueueSnackbar } = setup({ ...ONLY_EXCLUDED, trialGpuAvailability: [{ vendor: "nvidia", model: "v100", freeUnits: 0 }] });
      await submit();

      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      expect(screen.getByText("No GPU your free trial covers has free capacity right now. Try again later, or add credits.")).toBeInTheDocument();
      expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["Add credits"]);
    });

    it("opens Add credits to keep the excluded GPU, under its own context", async () => {
      const { submit, enqueueSnackbar, closeSnackbar, openAddCredits, analyticsService } = setup(ONLY_EXCLUDED);
      enqueueSnackbar.mockReturnValueOnce("gpu-block");
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

      expect(openAddCredits).toHaveBeenCalledWith({
        initialTab: "purchase",
        description: "Add credits to rent high-end GPUs, along with longer runtimes and the full Console.",
        context: "configure_choose_provider_trial_gpu",
        suggestFirstDeployment: false
      });
      expect(closeSnackbar).toHaveBeenCalledWith("gpu-block");
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_trial_gpu_switched", expect.anything());
    });

    it("changes nothing when the user already picked a covered GPU while the block was on screen", async () => {
      const { submit, enqueueSnackbar, analyticsService, formValues, setFormValue } = setup(ONLY_EXCLUDED);
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      setFormValue("services.0.profile.gpuModels", [{ vendor: "nvidia", name: "t4" }]);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Switch to V100" })));

      expect(formValues().services[0].profile.gpuModels).toEqual([{ vendor: "nvidia", name: "t4" }]);
      expect(analyticsService.track).not.toHaveBeenCalledWith("configure_trial_gpu_switched", expect.anything());
      expect(enqueueSnackbar).toHaveBeenCalledOnce();
    });

    it("checks which trial GPUs are free only for a user on a trial", () => {
      expect(setup({ isRestricted: true }).useTrialGpuAvailability).toHaveBeenCalledWith({ enabled: true });
      expect(setup({ isRestricted: false }).useTrialGpuAvailability).toHaveBeenCalledWith({ enabled: false });
    });

    it("leaves the excluded GPU of a user who is not on a trial alone, even with free trial GPUs known", async () => {
      const { submit, requestQuotes, enqueueSnackbar } = setup({ ...ONLY_EXCLUDED, isRestricted: false });

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
      expect(enqueueSnackbar).not.toHaveBeenCalled();
    });
  });

  describe("when the trial blocks both the deployment's size and its GPU", () => {
    const LIMIT = { maxCpu: 4, maxMemoryGi: 16 };

    it("fits the size and keeps only the GPU models the trial allows, so the next click requests quotes", async () => {
      const { submit, enqueueSnackbar, requestQuotes, formValues, analyticsService } = setup({
        isRestricted: true,
        trialResourceLimit: LIMIT,
        services: [
          {
            title: "llm",
            profile: {
              hasGpu: true,
              gpuModels: [
                { vendor: "nvidia", name: "h100" },
                { vendor: "nvidia", name: "t4" },
                { vendor: "nvidia", name: "" }
              ],
              cpu: 8,
              ram: 8,
              ramUnit: "Gi"
            }
          },
          { title: "web", profile: { cpu: 0.1, ram: 512, ramUnit: "Mi" } }
        ]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      expect(
        screen.getByText(`Service "llm" also accepts NVIDIA H100 and any NVIDIA GPU, which the free trial doesn't allow. Remove them from its GPU models.`)
      ).toBeInTheDocument();

      act(() => fireEvent.click(screen.getByRole("button", { name: "Fit to free trial" })));

      expect(formValues().services[0].profile).toEqual(
        expect.objectContaining({ cpu: 3.9, ram: 8, ramUnit: "Gi", gpuModels: [{ vendor: "nvidia", name: "t4" }] })
      );
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_size_fitted", { category: "deployments" });
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_gpu_switched", {
        category: "deployments",
        excludedModels: ["nvidia/h100", "nvidia/any"],
        isSizeFitted: true
      });
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("This deployment now requests 4 vCPU and 8.5 GiB of memory. It now uses only GPU models your trial allows.")).toBeInTheDocument();

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("switches the GPU and fits the size in one click when the service accepts no covered GPU, so the next click requests quotes", async () => {
      const { submit, enqueueSnackbar, requestQuotes, formValues, analyticsService } = setup({
        isRestricted: true,
        trialResourceLimit: LIMIT,
        trialGpuAvailability: [{ vendor: "nvidia", model: "v100", freeUnits: 66 }],
        services: [{ title: "llm", profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "h100" }], cpu: 8, ram: 32, ramUnit: "Gi" } }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
        `Service "llm" asks for NVIDIA H100, which the free trial doesn't allow.`,
        "Free trial GPUs with free capacity right now: V100.",
        "This deployment requests 8 vCPU and 32 GiB of memory. Free trial deployments are limited to 4 vCPU and 16 GiB of memory."
      ]);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Switch to V100 and resize" })));

      expect(formValues().services[0].profile).toEqual(
        expect.objectContaining({ cpu: 4, ram: 16, ramUnit: "Gi", gpuModels: [{ vendor: "nvidia", name: "v100", memory: "", interface: "" }] })
      );
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_size_fitted", { category: "deployments" });
      expect(analyticsService.track).toHaveBeenCalledWith("configure_trial_gpu_switched", {
        category: "deployments",
        excludedModels: ["nvidia/h100"],
        switchedTo: "nvidia/v100",
        isSizeFitted: true
      });
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("Resized to fit your free trial")).toBeInTheDocument();
      expect(screen.getByText("This deployment now requests 4 vCPU and 16 GiB of memory. It now uses only GPU models your trial allows.")).toBeInTheDocument();

      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("opens Add credits under the GPU context, since credits lift both blocks", async () => {
      const { submit, enqueueSnackbar, openAddCredits } = setup({
        isRestricted: true,
        trialResourceLimit: LIMIT,
        services: [{ title: "llm", profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "h100" }], cpu: 8, ram: 32, ramUnit: "Gi" } }]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      fireEvent.click(screen.getByRole("button", { name: "Add credits" }));

      expect(openAddCredits).toHaveBeenCalledWith(expect.objectContaining({ context: "configure_choose_provider_trial_gpu" }));
    });

    it("offers only Add credits and names the GPU to change when no GPU model the service accepts is allowed", async () => {
      const { submit, enqueueSnackbar } = setup({
        isRestricted: true,
        trialResourceLimit: LIMIT,
        services: [
          {
            title: "llm",
            profile: {
              hasGpu: true,
              gpuModels: [
                { vendor: "nvidia", name: "h100" },
                { vendor: "nvidia", name: "a100" }
              ],
              cpu: 8,
              ram: 8,
              ramUnit: "Gi"
            }
          }
        ]
      });
      await submit();

      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      expect(screen.getByText(`Service "llm" asks for NVIDIA H100 and NVIDIA A100, which the free trial doesn't allow.`)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Fit to free trial" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Add credits" })).toBeInTheDocument();
    });

    it("keeps the GPU models of a user who is not on a trial when fitting the size", async () => {
      const { submit, enqueueSnackbar, formValues } = setup({
        trialResourceLimit: LIMIT,
        services: [
          {
            title: "llm",
            profile: {
              hasGpu: true,
              gpuModels: [
                { vendor: "nvidia", name: "h100" },
                { vendor: "nvidia", name: "t4" }
              ],
              cpu: 8,
              ram: 8,
              ramUnit: "Gi"
            }
          }
        ]
      });
      await submit();
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);

      act(() => fireEvent.click(screen.getByRole("button", { name: "Fit to free trial" })));

      expect(formValues().services[0].profile.gpuModels).toEqual([
        { vendor: "nvidia", name: "h100" },
        { vendor: "nvidia", name: "t4" }
      ]);
      render(enqueueSnackbar.mock.calls[1][0] as ReactNode);
      expect(screen.getByText("This deployment now requests 4 vCPU and 8 GiB of memory.")).toBeInTheDocument();
    });
  });

  it("lets a block that offers no way past it hide on its own", async () => {
    const { submit, enqueueSnackbar } = setup({ validationErrors: ["/services/web: invalid"] });

    await submit();

    expect(enqueueSnackbar).toHaveBeenCalledWith(expect.anything(), { variant: "error" });
    render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("lets a trial deployment within the trial's size cap request quotes", async () => {
    const { requestQuotes, submit, analyticsService } = setup({
      trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
      services: [{ count: 1, profile: { cpu: 4, ram: 16, ramUnit: "Gi" } }]
    });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {} });
    expect(analyticsService.track).not.toHaveBeenCalled();
  });

  it("applies no size cap when none is in force", async () => {
    const { requestQuotes, submit } = setup({ services: [{ count: 4, profile: { cpu: 96, ram: 512, ramUnit: "Gi" } }] });

    await submit();

    expect(requestQuotes).toHaveBeenCalledWith(GENERATED_SDL, { screening: { placementCount: 0 }, name: "", secrets: {} });
  });

  describe("blocked click analytics", () => {
    it("records the invalid fields by path, without list positions or values, when the form rejects the submit", async () => {
      const { submit, analyticsService } = setup({
        services: [{ title: "web", profile: {} }],
        rejectWith: {
          services: {
            0: { image: { type: "manual", message: "Docker image name is required." } },
            1: { image: { type: "manual", message: "Docker image name is required." }, profile: { cpu: { type: "min", message: "Too few" } } }
          }
        }
      });

      await submit();

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", {
        category: "deployments",
        reasons: ["invalid_field"],
        invalidFields: ["services.image", "services.profile.cpu"]
      });
    });

    it("records an invalid generated SDL", async () => {
      const { submit, analyticsService } = setup({ validationErrors: ["/services/web/params/tee: missing required property 'gpu'"] });

      await submit();

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", { category: "deployments", reasons: ["sdl_invalid"] });
    });

    it("records unresolved secrets once however many are missing", async () => {
      const { submit, analyticsService } = setup({
        resolveSdlSecrets: () => ({
          references: new Map(),
          values: {},
          unresolved: [
            { serviceTitle: "web", label: "API_KEY", name: "API_KEY", isKeptReference: false },
            { serviceTitle: "web", label: "DB_PASSWORD", name: "DB_PASSWORD", isKeptReference: false }
          ]
        })
      });

      await submit();

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", { category: "deployments", reasons: ["unresolved_secret"] });
    });

    it("records a trial GPU block", async () => {
      const { submit, analyticsService } = setup({
        isRestricted: true,
        services: [{ profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "h100" }] } }]
      });

      await submit();

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", { category: "deployments", reasons: ["trial_gpu"] });
    });

    it("records every reason a single click was refused for, and explains each one", async () => {
      const { submit, analyticsService, enqueueSnackbar } = setup({
        isRestricted: true,
        trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
        validationErrors: ["/services/web: invalid"],
        services: [{ title: "web", count: 1, profile: { hasGpu: true, gpuModels: [{ vendor: "nvidia", name: "h100" }], cpu: 16, ram: 64, ramUnit: "Gi" } }]
      });

      await submit();

      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", {
        category: "deployments",
        reasons: ["sdl_invalid", "trial_gpu", "trial_size_limit"]
      });
      render(enqueueSnackbar.mock.calls[0][0] as ReactNode);
      expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
        "/services/web: invalid",
        `Service "web" asks for NVIDIA H100, which the free trial doesn't allow.`,
        "Couldn't check which GPUs your free trial covers right now. Choose another GPU model, or add credits.",
        "This deployment requests 16 vCPU and 64 GiB of memory. Free trial deployments are limited to 4 vCPU and 16 GiB of memory."
      ]);
    });

    it("records nothing for a click that goes on to request quotes", async () => {
      const { submit, analyticsService } = setup({});

      await submit();

      expect(analyticsService.track).not.toHaveBeenCalled();
    });
  });

  describe("while every GPU is locked for the trial", () => {
    const LOCKED_GPU_SERVICE = {
      title: "llm",
      profile: { hasGpu: true, gpu: 1, gpuModels: [{ vendor: "nvidia", name: "t4" }], cpu: 1, ram: 1, ramUnit: "Gi" }
    };

    it("requests quotes for a GPU deployment, a blocked model included, so the trial sees which providers can run it", async () => {
      const { submit, requestQuotes, enqueueSnackbar } = setup({
        isRestricted: true,
        isGpuLocked: true,
        services: [{ ...LOCKED_GPU_SERVICE, profile: { ...LOCKED_GPU_SERVICE.profile, gpuModels: [{ vendor: "nvidia", name: "h100" }] } }]
      });
      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
      expect(enqueueSnackbar).not.toHaveBeenCalled();
    });

    it("requests quotes for a GPU deployment larger than the trial size cap", async () => {
      const { submit, requestQuotes } = setup({
        isRestricted: true,
        isGpuLocked: true,
        trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
        services: [{ ...LOCKED_GPU_SERVICE, profile: { ...LOCKED_GPU_SERVICE.profile, cpu: 16, ram: 64 } }]
      });
      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });

    it("still holds a deployment without a GPU to the trial size cap", async () => {
      const { submit, requestQuotes, analyticsService } = setup({
        isRestricted: true,
        isGpuLocked: true,
        trialResourceLimit: { maxCpu: 4, maxMemoryGi: 16 },
        services: [{ title: "web", profile: { hasGpu: false, cpu: 16, ram: 1, ramUnit: "Gi" } }]
      });
      await submit();

      expect(requestQuotes).not.toHaveBeenCalled();
      expect(analyticsService.track).toHaveBeenCalledWith("configure_choose_provider_blocked", { category: "deployments", reasons: ["trial_size_limit"] });
    });

    it("lets a deployment without a GPU through", async () => {
      const { submit, requestQuotes } = setup({
        isRestricted: true,
        isGpuLocked: true,
        services: [{ title: "web", profile: { hasGpu: false, cpu: 1, ram: 1, ramUnit: "Gi" } }]
      });
      await submit();

      expect(requestQuotes).toHaveBeenCalledOnce();
    });
  });

  function setup(input: {
    deploymentName?: string;
    validationErrors?: string[];
    isRestricted?: boolean;
    isGpuLocked?: boolean;
    trialResourceLimit?: TrialResourceLimit;
    trialGpuAvailability?: TrialGpuAvailability[];
    gpuCatalog?: GpuVendor[];
    services?: Array<{
      title?: string;
      count?: number;
      profile: { hasGpu?: boolean; gpu?: number; gpuModels?: Array<{ vendor: string; name?: string }>; cpu?: number; ram?: number; ramUnit?: string };
    }>;
    resolveSdlSecrets?: typeof DEPENDENCIES.resolveSdlSecrets;
    inheritedSecrets?: ReturnType<typeof DEPENDENCIES.useInheritedSecrets>;
    onInvalid?: (errors: FieldErrors) => void;
    rejectWith?: FieldErrors;
    placements?: Array<{ id: string; name: string; regions?: string[] }>;
    screenedProviderCount?: number;
    notBiddingProviderCount?: number;
  }) {
    const requestQuotes = vi.fn();
    const flow = mock<DeploymentFlow>({ actions: mock<DeploymentFlowActions>({ requestQuotes }) });
    const enqueueSnackbar = vi.fn<ReturnType<typeof DEPENDENCIES.useSnackbar>["enqueueSnackbar"]>();
    const closeSnackbar = vi.fn<ReturnType<typeof DEPENDENCIES.useSnackbar>["closeSnackbar"]>();
    const openAddCredits = vi.fn<ReturnType<typeof DEPENDENCIES.useAddCredits>>();
    const analyticsService = mock<AnalyticsService>();
    const generateSdl = vi.fn(() => GENERATED_SDL);
    const countScreenedProviders = vi.fn(() => input.screenedProviderCount);
    const countNotBiddingProviders = vi.fn(() => input.notBiddingProviderCount);
    const useTrialGpuAvailability = vi.fn<typeof DEPENDENCIES.useTrialGpuAvailability>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useTrialGpuAvailability>>(), { data: input.trialGpuAvailability })
    );
    const checkProviders = vi.fn<ReturnType<typeof DEPENDENCIES.useVerificationProviderPreflight>>().mockResolvedValue([]);
    const dependencies: typeof DEPENDENCIES = {
      useVerificationProviderPreflight: () => checkProviders,
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar, closeSnackbar }),
      useAddCredits: () => openAddCredits,
      useGpuModels: () => Object.assign(mock<ReturnType<typeof DEPENDENCIES.useGpuModels>>(), { data: input.gpuCatalog }),
      useTrialGpuAvailability,
      Snackbar,
      Button,
      generateSdl,
      validateGeneratedSdl: () => input.validationErrors ?? [],
      resolveSdlSecrets: input.resolveSdlSecrets ?? resolveSdlSecrets,
      useInheritedSecrets: () => input.inheritedSecrets ?? null,
      useTrialGate: () => ({ isRestricted: input.isRestricted ?? false, isWalletReady: true, isGpuLocked: input.isGpuLocked ?? false }),
      useTrialResourceLimit: () => input.trialResourceLimit,
      useCachedScreenedProviderCount: () => countScreenedProviders,
      useCachedNotBiddingProviderCount: () => countNotBiddingProviders,
      useServices: () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService })
    };
    const services = (input.services ?? []).map(service => ({ count: 1, ...service, profile: { storage: [], ...service.profile } }));
    let form: UseFormReturn | undefined;
    const Wrapper = ({ children }: PropsWithChildren) => {
      form = useForm<FieldValues>({
        defaultValues: { placements: input.placements ?? [], services },
        resolver: input.rejectWith ? async () => ({ values: {}, errors: input.rejectWith as FieldErrors }) : undefined
      });
      return <FormProvider {...form}>{children}</FormProvider>;
    };
    const { result } = renderHook(() => useRequestQuotes({ flow, deploymentName: input.deploymentName ?? "", onInvalid: input.onInvalid }, dependencies), {
      wrapper: Wrapper
    });

    return {
      checkProviders,
      requestQuotes,
      enqueueSnackbar,
      closeSnackbar,
      openAddCredits,
      useTrialGpuAvailability,
      formValues: () => form!.getValues(),
      setFormValue: (name: string, value: unknown) => act(() => form!.setValue(name, value)),
      analyticsService,
      generateSdl,
      countScreenedProviders,
      countNotBiddingProviders,
      submit: () => act(() => result.current())
    };
  }
});
