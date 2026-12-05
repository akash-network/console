import { FormProvider, useForm } from "react-hook-form";
import { TooltipProvider } from "@akashnetwork/ui/components";
import { describe, expect, it, vi } from "bun:test";
import { createStore, Provider as JotaiProvider } from "jotai";

import type { SdlBuilderFormValuesType } from "@src/types";
import { LogCollectorControl } from "./LogCollectorControl";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildSDLService } from "@tests/seeders/sdlService";

describe(LogCollectorControl.name, () => {
  it("adds log-collector service when checkbox is checked", async () => {
    const { user, form, targetService } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);

    const formValues = form.getValues();

    expect(formValues.services).toHaveLength(2);
    const logCollectorService = formValues.services.find(service => service.title === `${targetService.title}-log-collector`);
    expect(logCollectorService).toBeDefined();
    expect(logCollectorService?.image).toMatch(/ghcr\.io\/akash-network\/log-collector:\d+\.\d+\.\d+/);
    expect(logCollectorService?.placementId).toBe(targetService.placementId);
    expect(logCollectorService?.pricing).toMatchObject(targetService.pricing);
  });

  it("removes log-collector service when checkbox is unchecked", async () => {
    const { user, form, targetService } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);
    await user.click(checkbox);

    const formValues = form.getValues();

    expect(formValues.services).toHaveLength(1);
    const logCollectorService = formValues.services.find(service => service.title === `${targetService.title}-log-collector`);
    expect(logCollectorService).toBeUndefined();
  });

  it("removes log-collector service when target service is removed", async () => {
    const { user, form } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);

    await act(async () => {
      form.setValue("services", [form.getValues("services.1")]);
    });

    expect(form.getValues("services.1")).toBeUndefined();
  });

  it("updates log-collector service title when target service title is changed", async () => {
    const { user, form } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);
    await act(async () => {
      form.setValue("services.0.title", "new-title");
    });

    await vi.waitFor(async () => {
      expect(form.getValues("services.1.title")).toBe(`new-title-log-collector`);
    });
  });

  it("updates log-collector pod selector label when target service title is changed", async () => {
    const { user, form } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);

    await act(async () => {
      form.setValue("services.0.title", "new-title");
    });

    await vi.waitFor(
      async () => {
        const selector = form.getValues("services.1.env")?.find(env => env.key === "POD_LABEL_SELECTOR");
        expect(selector?.value).toBe("akash.network/manifest-service=new-title");
      },
      { timeout: 1000 }
    );
  });

  it("updates log-collector placement when target service placement is changed", async () => {
    const { user, form, targetService } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);

    await vi.waitFor(() => {
      expect(form.getValues("services.1.title")).toBe(`${targetService.title}-log-collector`);
    });

    const newPlacementId = "placement-new";
    await act(async () => {
      form.setValue("services.0.placementId", newPlacementId);
    });

    await vi.waitFor(
      () => {
        expect(form.getValues("services.1.placementId")).toBe(newPlacementId);
      },
      { timeout: 1000 }
    );
  });

  it("updates log-collector pricing when target service pricing is changed", async () => {
    const { user, form, targetService } = await setup();
    const checkbox = screen.getByRole("checkbox");
    await user.click(checkbox);

    await vi.waitFor(() => {
      expect(form.getValues("services.1.title")).toBe(`${targetService.title}-log-collector`);
    });

    const newPricing = { amount: 42_000, denom: "uact" };
    await act(async () => {
      form.setValue("services.0.pricing", newPricing);
    });

    await vi.waitFor(
      () => {
        expect(form.getValues("services.1.pricing")).toEqual(newPricing);
      },
      { timeout: 1000 }
    );
  });

  async function setup() {
    const targetService = buildSDLService();
    const formValues = {
      services: [targetService]
    };
    let maybeForm: ReturnType<typeof useForm<SdlBuilderFormValuesType>>;

    const TestWrapper = ({ children }: { children: React.ReactNode }) => {
      const methods = useForm<SdlBuilderFormValuesType>({
        defaultValues: formValues
      });
      maybeForm = methods;

      return <FormProvider {...methods}>{children}</FormProvider>;
    };

    const user = userEvent.setup();
    const result = render(
      <JotaiProvider store={createStore()}>
        <TooltipProvider>
          <TestWrapper>
            <LogCollectorControl serviceIndex={0} />
          </TestWrapper>
        </TooltipProvider>
      </JotaiProvider>
    );

    return {
      ...result,
      user,
      form: await vi.waitFor(() => maybeForm),
      targetService
    };
  }
});
