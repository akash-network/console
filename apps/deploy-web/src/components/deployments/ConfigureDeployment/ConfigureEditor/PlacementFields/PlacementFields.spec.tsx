import type { PropsWithChildren } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";

import type { SdlBuilderFormValuesType } from "@src/types";
import { defaultPlacement, defaultService } from "@src/utils/sdl/data";
import type { DEPENDENCIES } from "./PlacementFields";
import { PlacementFields } from "./PlacementFields";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(PlacementFields.name, () => {
  it("edits the name of the placement it shows", async () => {
    const { getValues } = setup({ placementIndex: 1 });

    await userEvent.clear(screen.getByLabelText("Placement name"));
    await userEvent.type(screen.getByLabelText("Placement name"), "gpu-pool");

    expect(getValues().placements[1].name).toBe("gpu-pool");
    expect(getValues().placements[0].name).toBe("placement-1");
  });

  it("hands the region picker the placement it shows", () => {
    const { RegionSelect } = setup({ placementIndex: 1 });

    expect(RegionSelect).toHaveBeenCalledWith(expect.objectContaining({ placementIndex: 1, disabled: false }), expect.anything());
  });

  it.each([
    [1, "1 service in this placement"],
    [3, "3 services in this placement"]
  ])("counts %i service(s) in the placement", (serviceCount, text) => {
    setup({ serviceCount });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("disables the name and the region while locked", () => {
    const { RegionSelect } = setup({ locked: true });

    expect(screen.getByLabelText("Placement name")).toBeDisabled();
    expect(RegionSelect).toHaveBeenCalledWith(expect.objectContaining({ disabled: true }), expect.anything());
  });

  it("binds the verification editor to the selected placement and its current name", async () => {
    const { PlacementVerificationEditor, useFlag } = setup({ placementIndex: 1, verificationEnabled: true });
    expect(useFlag).toHaveBeenCalledWith("provider_verification");
    expect(PlacementVerificationEditor).toHaveBeenCalledWith(
      expect.objectContaining({ placementName: "placement-2", placementIndex: 1, locked: false }),
      expect.anything()
    );
    await userEvent.clear(screen.getByLabelText("Placement name"));
    await userEvent.type(screen.getByLabelText("Placement name"), "edge");
    expect(PlacementVerificationEditor).toHaveBeenLastCalledWith(expect.objectContaining({ placementName: "edge", placementIndex: 1 }), expect.anything());
  });

  it("omits the verification editor when the feature is disabled", () => {
    const { PlacementVerificationEditor } = setup({ verificationEnabled: false });
    expect(PlacementVerificationEditor).not.toHaveBeenCalled();
  });

  function setup(input: { placementIndex?: number; serviceCount?: number; locked?: boolean; verificationEnabled?: boolean }) {
    const first = defaultPlacement({ name: "placement-1" });
    const second = defaultPlacement({ name: "placement-2" });
    const values: SdlBuilderFormValuesType = { placements: [first, second], services: [defaultService(first.id)], endpoints: [] };
    const RegionSelect = vi.fn(() => null);
    const PlacementVerificationEditor = vi.fn(() => null);
    const useFlag = vi.fn(() => input.verificationEnabled ?? false);
    const dependencies: typeof DEPENDENCIES = { RegionSelect, useFlag, PlacementVerificationEditor };
    let getValues: () => SdlBuilderFormValuesType = () => values;
    const Wrapper = ({ children }: PropsWithChildren) => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values });
      getValues = form.getValues;
      return <FormProvider {...form}>{children}</FormProvider>;
    };

    render(
      <Wrapper>
        <PlacementFields placementIndex={input.placementIndex ?? 0} serviceCount={input.serviceCount ?? 1} locked={input.locked} dependencies={dependencies} />
      </Wrapper>
    );

    return { RegionSelect, PlacementVerificationEditor, useFlag, getValues: () => getValues() };
  }
});
