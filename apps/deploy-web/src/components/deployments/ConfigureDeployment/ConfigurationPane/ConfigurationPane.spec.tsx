import type { PropsWithChildren, ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "bun:test";

import type { SdlBuilderFormValuesType } from "@src/types";
import { defaultPlacement, defaultService } from "@src/utils/sdl/data";
import { defaultServiceWithPlacement } from "@src/utils/sdl/data";
import { DEPENDENCIES as HARDWARE_DEPENDENCIES, HardwareSection } from "./HardwareSection/HardwareSection";
import type { ConfigurationLock } from "./configurationLock";
import { ConfigurationPane, DEPENDENCIES } from "./ConfigurationPane";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

describe(ConfigurationPane.name, () => {
  it("shows the selected service title", () => {
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: values.services[0].id });

    expect(screen.getByText(/api/)).toBeInTheDocument();
  });

  it("shows no target when the selection matches no service", () => {
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: "missing" });

    expect(screen.queryByText("api")).not.toBeInTheDocument();
  });

  it("renders the image section for the selected service index", () => {
    const ImageSection = vi.fn(() => null);
    const values = defaultServiceWithPlacement({ title: "api" });

    setup({ values, selectedServiceId: values.services[0].id, dependencies: { ImageSection } });

    expect(ImageSection).toHaveBeenCalledWith(expect.objectContaining({ serviceIndex: 0 }), expect.anything());
  });

  it("renders the hardware section for the selected service index", () => {
    const HardwareSection = vi.fn(() => null);
    const values = defaultServiceWithPlacement({ title: "api" });

    setup({ values, selectedServiceId: values.services[0].id, dependencies: { HardwareSection } });

    expect(HardwareSection).toHaveBeenCalledWith(expect.objectContaining({ serviceIndex: 0 }), expect.anything());
  });

  it("renders the additional section for the selected service index", () => {
    const AdditionalSection = vi.fn(() => null);
    const values = defaultServiceWithPlacement({ title: "api" });

    setup({ values, selectedServiceId: values.services[0].id, dependencies: { AdditionalSection } });

    expect(AdditionalSection).toHaveBeenCalledWith(expect.objectContaining({ serviceIndex: 0 }), expect.anything());
  });

  it("shows the newly selected service's values after switching services", () => {
    const placement = defaultPlacement();
    const serviceA = defaultService(placement.id, {
      title: "api",
      profile: {
        cpu: 0.5,
        gpu: 1,
        gpuModels: [{ vendor: "nvidia" }],
        hasGpu: false,
        ram: 512,
        ramUnit: "Mi",
        storage: [{ size: 1, unit: "Gi", isPersistent: false, type: "beta2" }]
      }
    });
    const serviceB = defaultService(placement.id, {
      title: "worker",
      profile: {
        cpu: 0.5,
        gpu: 1,
        gpuModels: [{ vendor: "nvidia" }],
        hasGpu: false,
        ram: 2048,
        ramUnit: "Mi",
        storage: [{ size: 9, unit: "Gi", isPersistent: false, type: "beta2" }]
      }
    });
    const values: SdlBuilderFormValuesType = { placements: [placement], services: [serviceA, serviceB], endpoints: [] };

    /** GpuCard fetches GPU models via React Query; stub it so this pane test stays provider-free and asserts only the Memory/Storage values. */
    const HardwareSectionWithStubbedGpu: typeof HardwareSection = props => (
      <HardwareSection {...props} dependencies={{ ...HARDWARE_DEPENDENCIES, GpuCard: () => null }} />
    );
    const dependencies = { ...DEPENDENCIES, HardwareSection: HardwareSectionWithStubbedGpu, AdditionalSection: () => null };

    const Tree = ({ selectedServiceId }: { selectedServiceId: string }) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values });
      return (
        <FormProvider {...form}>
          <ConfigurationPane selectedServiceId={selectedServiceId} dependencies={dependencies} />
        </FormProvider>
      );
    };

    const { rerender } = render(<Tree selectedServiceId={serviceA.id} />);
    expect(screen.getByLabelText("Memory")).toHaveValue(512);

    rerender(<Tree selectedServiceId={serviceB.id} />);

    expect(screen.getByLabelText("Memory")).toHaveValue(2048);
    expect(screen.getByLabelText("Storage")).toHaveValue(9);
  });

  it("locks the structural sections but leaves the image editable while only the on-chain fields are locked", () => {
    const ImageSection = vi.fn(() => null);
    const HardwareSection = vi.fn(() => null);
    const AdditionalSection = vi.fn(() => null);
    const values = defaultServiceWithPlacement({ title: "api" });

    setup({ values, selectedServiceId: values.services[0].id, locked: "onchain", dependencies: { ImageSection, HardwareSection, AdditionalSection } });

    expect(HardwareSection).toHaveBeenCalledWith(expect.objectContaining({ locked: true }), expect.anything());
    expect(AdditionalSection).toHaveBeenCalledWith(expect.objectContaining({ locked: "onchain" }), expect.anything());
    expect(ImageSection).toHaveBeenCalledWith(expect.objectContaining({ locked: false }), expect.anything());
  });

  it("locks every section while a create/close/deploy is in flight", () => {
    const ImageSection = vi.fn(() => null);
    const HardwareSection = vi.fn(() => null);
    const AdditionalSection = vi.fn(() => null);
    const values = defaultServiceWithPlacement({ title: "api" });

    setup({ values, selectedServiceId: values.services[0].id, locked: "all", dependencies: { ImageSection, HardwareSection, AdditionalSection } });

    expect(HardwareSection).toHaveBeenCalledWith(expect.objectContaining({ locked: true }), expect.anything());
    expect(AdditionalSection).toHaveBeenCalledWith(expect.objectContaining({ locked: "all" }), expect.anything());
    expect(ImageSection).toHaveBeenCalledWith(expect.objectContaining({ locked: true }), expect.anything());
  });

  it("shows a header above the selected service's sections", () => {
    const ImageSection = vi.fn(() => <div data-testid="image-section" />);
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: values.services[0].id, header: <section aria-label="Template variables" />, dependencies: { ImageSection } });

    const header = screen.getByRole("region", { name: "Template variables" });
    expect(screen.getByRole("region", { name: /2\. Configuration/ })).toContainElement(header);
    expect(header.compareDocumentPosition(screen.getByTestId("image-section")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("adds nothing above the selected service's sections without a header", () => {
    const ImageSection = vi.fn(() => <div data-testid="image-section" />);
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: values.services[0].id, dependencies: { ImageSection } });

    expect(screen.getByTestId("image-section").parentElement?.previousElementSibling).toBeNull();
  });

  it("keeps the header while no service is selected", () => {
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: "missing", header: <section aria-label="Template variables" /> });

    expect(screen.getByRole("region", { name: "Template variables" })).toBeInTheDocument();
  });

  it("renders the actions slot in the pane header", () => {
    const values = defaultServiceWithPlacement({ title: "api" });
    setup({ values, selectedServiceId: values.services[0].id, actions: <button type="button">Import / export</button> });

    expect(screen.getByRole("button", { name: "Import / export" })).toBeInTheDocument();
  });

  function setup(input: {
    values: SdlBuilderFormValuesType;
    selectedServiceId: string;
    locked?: ConfigurationLock;
    actions?: ReactNode;
    header?: ReactNode;
    dependencies?: Partial<typeof DEPENDENCIES>;
  }) {
    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: input.values });
      return <FormProvider {...form}>{children}</FormProvider>;
    };
    return render(
      <Wrapper>
        <ConfigurationPane
          selectedServiceId={input.selectedServiceId}
          locked={input.locked}
          actions={input.actions}
          header={input.header}
          dependencies={MockComponents(DEPENDENCIES, input.dependencies)}
        />
      </Wrapper>
    );
  }
});
