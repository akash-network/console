import type { PropsWithChildren } from "react";
import { useEffect } from "react";
import type { Resolver } from "react-hook-form";
import { FormProvider, useForm } from "react-hook-form";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it } from "bun:test";

import { zodFormResolver } from "@src/lib/zod/zodFormResolver/zodFormResolver";
import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import type { SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { SdlBuilderFormValuesSchema } from "@src/types";
import { defaultPlacement, defaultService } from "@src/utils/sdl/data";
import { ComputeResourcesCard, DEPENDENCIES } from "./ComputeResourcesCard";

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(ComputeResourcesCard.name, () => {
  it("writes the CPU count to the service profile", async () => {
    const { getValues } = setup({});

    const input = screen.getByLabelText("vCPU");
    await userEvent.clear(input);
    await userEvent.type(input, "2");

    expect(getValues().services[0].profile.cpu).toBe(2);
  });

  it("clears the CPU count instead of writing NaN", async () => {
    const { getValues } = setup({});

    await userEvent.clear(screen.getByLabelText("vCPU"));

    expect(getValues().services[0].profile.cpu).toBeNull();
  });

  it("points each service's vCPU label at its own input", () => {
    setup({ serviceCount: 2 });

    const [firstLabel, secondLabel] = screen.getAllByText("vCPU") as HTMLLabelElement[];
    const [firstInput, secondInput] = screen.getAllByRole("spinbutton", { name: "vCPU" });
    expect(firstLabel.control).toBe(firstInput);
    expect(secondLabel.control).toBe(secondInput);
  });

  it("seeds vCPU, memory and storage from the service profile", () => {
    setup({ ram: 512, ramUnit: "Mi", storageSize: 10, storageUnit: "Gi" });

    expect(screen.getByLabelText("vCPU")).toHaveValue(0.5);
    expect(screen.getByLabelText("Memory")).toHaveValue(512);
    expect(screen.getByLabelText("Storage")).toHaveValue(10);
  });

  it("disables every compute input while locked", () => {
    setup({ locked: true });

    expect(screen.getByLabelText("vCPU")).toBeDisabled();
    expect(screen.getByLabelText("Memory")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Memory unit" })).toBeDisabled();
    expect(screen.getByLabelText("Storage")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Storage unit" })).toBeDisabled();
  });

  it("updates memory through the number+unit input", async () => {
    const { getValues } = setup({ ram: 512, ramUnit: "Mi" });

    const input = screen.getByLabelText("Memory");
    await userEvent.clear(input);
    await userEvent.type(input, "1024");

    expect(getValues().services[0].profile.ram).toBe(1024);
  });

  it("shows an inline error on the CPU field", async () => {
    setup({ cpuError: "CPU count is required." });

    expect(await screen.findByText("CPU count is required.")).toBeInTheDocument();
  });

  it("marks the CPU input as invalid when the field has an error", async () => {
    setup({ cpuError: "CPU count is required." });

    await screen.findByText("CPU count is required.");
    expect(screen.getByLabelText("vCPU")).toHaveClass("ring-destructive");
  });

  it("reports a cleared vCPU as required once it loses focus", async () => {
    setup({ mode: "onTouched", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    await userEvent.clear(screen.getByLabelText("vCPU"));
    await userEvent.tab();

    expect(await screen.findByText("CPU count is required.")).toBeInTheDocument();
  });

  it("shows the storage error inline when storage exceeds the maximum", async () => {
    setup({ storageSize: 1, storageUnit: "Gi", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    const input = screen.getByLabelText("Storage");
    await userEvent.clear(input);
    await userEvent.type(input, "99999");

    expect(await screen.findByText(/Maximum amount of storage/i)).toBeInTheDocument();
  });

  it("shows the memory error inline when memory exceeds the maximum", async () => {
    setup({ ram: 512, ramUnit: "Mi", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    const input = screen.getByLabelText("Memory");
    await userEvent.clear(input);
    await userEvent.type(input, "9999999");

    expect(await screen.findByText(/Maximum amount of memory/i)).toBeInTheDocument();
  });

  it("accepts a fractional memory value without flagging it as required", async () => {
    const { getValues } = setup({ ram: 1, ramUnit: "Gi", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    const input = screen.getByLabelText("Memory");
    await userEvent.clear(input);
    await userEvent.type(input, "0.5");

    expect(getValues().services[0].profile.ram).toBe(0.5);
    expect(screen.queryByText("RAM is required.")).not.toBeInTheDocument();
    expect(screen.queryByText(/Minimum amount of memory/i)).not.toBeInTheDocument();
  });

  it("shows a minimum error rather than a required error when memory is below 1 Mi", async () => {
    setup({ ram: 256, ramUnit: "Mi", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    const input = screen.getByLabelText("Memory");
    await userEvent.clear(input);
    await userEvent.type(input, "0.5");

    expect(await screen.findByText(/Minimum amount of memory/i)).toBeInTheDocument();
    expect(screen.queryByText("RAM is required.")).not.toBeInTheDocument();
  });

  it("shows a required error when memory is cleared", async () => {
    setup({ ram: 256, ramUnit: "Mi", resolver: zodFormResolver(SdlBuilderFormValuesSchema) });

    await userEvent.clear(screen.getByLabelText("Memory"));

    expect(await screen.findByText("RAM is required.")).toBeInTheDocument();
  });

  it("tracks the CPU count on blur", async () => {
    const { analyticsService } = setup({});

    const cpuInput = screen.getByLabelText("vCPU");
    await userEvent.clear(cpuInput);
    await userEvent.type(cpuInput, "2");
    fireEvent.blur(cpuInput);

    expect(analyticsService.track).toHaveBeenCalledWith("configure_cpu_count_changed", { category: "deployments", count: 2 });
  });

  it("does not track the CPU count when it is unchanged on blur", () => {
    const { analyticsService } = setup({});

    const cpuInput = screen.getByLabelText("vCPU");
    fireEvent.focus(cpuInput);
    fireEvent.blur(cpuInput);

    expect(analyticsService.track).not.toHaveBeenCalledWith("configure_cpu_count_changed", expect.anything());
  });

  it("does not track the CPU count when the field is cleared to an empty value", async () => {
    const { analyticsService } = setup({});

    const cpuInput = screen.getByLabelText("vCPU");
    await userEvent.clear(cpuInput);
    fireEvent.blur(cpuInput);

    expect(analyticsService.track).not.toHaveBeenCalledWith("configure_cpu_count_changed", expect.anything());
  });

  it("writes the chosen CPU architecture to the service profile", async () => {
    const { getValues } = setup({});

    await userEvent.click(screen.getByLabelText("CPU Architecture"));
    await userEvent.click(screen.getByRole("option", { name: "arm64" }));

    expect(getValues().services[0].profile.arch).toBe("arm64");
  });

  it("clears the architecture when the default is chosen, so the SDL keeps writing none", async () => {
    const { getValues } = setup({ arch: "arm64" });

    await userEvent.click(screen.getByLabelText("CPU Architecture"));
    await userEvent.click(screen.getByRole("option", { name: "Default (amd64)" }));

    expect(getValues().services[0].profile.arch).toBeUndefined();
  });

  it("offers only the default and arm64 architectures", async () => {
    setup({});

    await userEvent.click(screen.getByLabelText("CPU Architecture"));

    expect((await screen.findAllByRole("option")).map(option => option.textContent)).toEqual(["Default (amd64)", "arm64"]);
  });

  it("keeps showing an amd64 architecture an imported SDL pins", async () => {
    setup({ arch: "amd64" });

    expect(screen.getByLabelText("CPU Architecture")).toHaveTextContent("amd64");
    expect(screen.getByLabelText("CPU Architecture")).not.toHaveTextContent("Default");

    await userEvent.click(screen.getByLabelText("CPU Architecture"));

    expect((await screen.findAllByRole("option")).map(option => option.textContent)).toEqual(["Default (amd64)", "arm64", "amd64"]);
  });

  it("tracks the chosen CPU architecture", async () => {
    const { analyticsService } = setup({});

    await userEvent.click(screen.getByLabelText("CPU Architecture"));
    await userEvent.click(screen.getByRole("option", { name: "arm64" }));

    expect(analyticsService.track).toHaveBeenCalledWith("configure_cpu_arch_changed", { category: "deployments", arch: "arm64" });
  });

  it("hides the architecture selector while the flag is off", () => {
    setup({ isCpuArchEnabled: false });

    expect(screen.queryByLabelText("CPU Architecture")).not.toBeInTheDocument();
  });

  it("shows an imported architecture even while the flag is off", () => {
    setup({ isCpuArchEnabled: false, arch: "arm64" });

    expect(screen.getByLabelText("CPU Architecture")).toBeInTheDocument();
  });

  it("disables the architecture selector while locked", () => {
    setup({ locked: true });

    expect(screen.getByLabelText("CPU Architecture")).toBeDisabled();
  });

  function setup(input: {
    ram?: number;
    ramUnit?: string;
    storageSize?: number;
    storageUnit?: string;
    cpuError?: string;
    locked?: boolean;
    arch?: "amd64" | "arm64";
    isCpuArchEnabled?: boolean;
    serviceCount?: number;
    mode?: "onChange" | "onTouched";
    resolver?: Resolver<SdlBuilderFormValuesType>;
    dependencies?: Partial<typeof DEPENDENCIES>;
  }) {
    const profile: ServiceType["profile"] = {
      cpu: 0.5,
      arch: input.arch,
      gpu: 1,
      gpuModels: [{ vendor: "nvidia" }],
      hasGpu: false,
      ram: input.ram ?? 256,
      ramUnit: input.ramUnit ?? "Mi",
      storage: [{ size: input.storageSize ?? 1, unit: input.storageUnit ?? "Gi", isPersistent: false, type: "beta2" }]
    };
    const placement = defaultPlacement();
    const values: SdlBuilderFormValuesType = {
      placements: [placement],
      services: Array.from({ length: input.serviceCount ?? 1 }, (_, index) => defaultService(placement.id, { title: `service-${index + 1}`, profile })),
      endpoints: []
    };

    let getValues: () => SdlBuilderFormValuesType = () => values;
    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values, mode: input.mode ?? "onChange", resolver: input.resolver });
      getValues = form.getValues;
      const { setError } = form;
      useEffect(() => {
        if (input.cpuError) {
          setError(`services.${0}.profile.cpu`, { message: input.cpuError });
        }
      }, [input.cpuError, setError]);
      return <FormProvider {...form}>{children}</FormProvider>;
    };

    const analyticsService = mock<AnalyticsService>();
    const useServices: typeof DEPENDENCIES.useServices = () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ analyticsService });
    const useFlag: typeof DEPENDENCIES.useFlag = () => input.isCpuArchEnabled ?? true;

    render(
      <Wrapper>
        {values.services.map((service, serviceIndex) => (
          <ComputeResourcesCard
            key={service.id}
            serviceIndex={serviceIndex}
            locked={input.locked}
            dependencies={{ ...DEPENDENCIES, useServices, useFlag, ...input.dependencies }}
          />
        ))}
      </Wrapper>
    );

    return { getValues: () => getValues(), analyticsService };
  }
});
