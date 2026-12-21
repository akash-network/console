import type { ComponentProps } from "react";
import { useMemo, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "bun:test";

import type { SdlBuilderFormValuesType, ServiceType } from "@src/types";
import { defaultPlacement, defaultService } from "@src/utils/sdl/data";
import type { ImageFieldCue } from "../../ImageFieldCueProvider/ImageFieldCueProvider";
import { ImageFieldCueProvider } from "../../ImageFieldCueProvider/ImageFieldCueProvider";
import { DEPENDENCIES as SERVICE_CARD_DEPENDENCIES, ServiceCard } from "../ServiceCard/ServiceCard";
import { DEPENDENCIES, ServiceStack } from "./ServiceStack";

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

type CardProps = ComponentProps<typeof ServiceCard>;

describe(ServiceStack.name, () => {
  it("renders a card per service with the index the placement manager gave it", () => {
    const { cardProps } = setup({});

    expect(cardProps("web")).toMatchObject({ serviceIndex: 0 });
    expect(cardProps("api")).toMatchObject({ serviceIndex: 2 });
  });

  it("shows the deployment's trial size cap on the selected service's card only", () => {
    const { cardProps } = setup({ selectedServiceId: "api" });

    expect([cardProps("web").showsDeploymentLimit, cardProps("api").showsDeploymentLimit]).toEqual([false, true]);
  });

  it("moves the deployment's trial size cap to an open card when the selected card collapses", () => {
    const { cardProps } = setup({ selectedServiceId: "api" });

    act(() => cardProps("api").onExpandedChange(false));

    expect([cardProps("web").showsDeploymentLimit, cardProps("api").showsDeploymentLimit]).toEqual([true, false]);
  });

  it("expands the first service's card by default", () => {
    const { cardProps } = setup({ selectedServiceId: "api" });

    expect(cardProps("web").isExpanded).toBe(true);
  });

  it("expands the card of the service that gets selected", () => {
    const { cardProps, rerender } = setup({ selectedServiceId: "web" });
    expect(cardProps("api").isExpanded).toBe(false);

    rerender({ selectedServiceId: "api" });

    expect(cardProps("api").isExpanded).toBe(true);
  });

  it("expands the selected service's card again when an image field cue points at it", () => {
    const { cardProps, rerender } = setup({ selectedServiceId: "api" });
    act(() => cardProps("api").onExpandedChange(false));
    expect(cardProps("api").isExpanded).toBe(false);

    rerender({ cue: { serviceId: "api", reason: "refused_submit" } });

    expect(cardProps("api").isExpanded).toBe(true);
  });

  it("expands the card an image field cue points at when the stack is first shown", () => {
    const { cardProps } = setup({ selectedServiceId: "web", cue: { serviceId: "api", reason: "refused_submit" } });

    expect(cardProps("api").isExpanded).toBe(true);
  });

  it("lets the user collapse a card again while the cue that opened it still stands", () => {
    const cue: ImageFieldCue = { serviceId: "api", reason: "refused_submit" };
    const { cardProps, rerender } = setup({ selectedServiceId: "api", cue });

    act(() => cardProps("api").onExpandedChange(false));
    rerender({ cue });

    expect(cardProps("api").isExpanded).toBe(false);
  });

  it("opens a collapsed service and puts the focus in its image field when a cue points at it", async () => {
    const { raiseCue } = setupWithImageFields();
    await userEvent.click(screen.getByRole("button", { name: "Collapse api" }));
    expect(within(screen.getByRole("region", { name: "api service" })).queryByRole("textbox", { name: "Docker image" })).not.toBeInTheDocument();

    raiseCue({ serviceId: "api", reason: "refused_submit" });

    await waitFor(() => expect(within(screen.getByRole("region", { name: "api service" })).getByRole("textbox", { name: "Docker image" })).toHaveFocus());
  });

  it("selects a service when its card is expanded", () => {
    const { cardProps, onSelectService } = setup({ selectedServiceId: "web" });

    act(() => cardProps("api").onExpandedChange(true));

    expect(onSelectService).toHaveBeenCalledWith("api");
    expect(cardProps("api").isExpanded).toBe(true);
  });

  it("collapses a card without changing the selection", () => {
    const { cardProps, onSelectService } = setup({ selectedServiceId: "web" });

    act(() => cardProps("web").onExpandedChange(false));

    expect(cardProps("web").isExpanded).toBe(false);
    expect(onSelectService).not.toHaveBeenCalled();
  });

  it("renders no card while the selection is cleared around a splice", () => {
    const { ServiceCard } = setup({ selectedServiceId: "" });

    expect(ServiceCard).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Add service" })).not.toBeInTheDocument();
  });

  it("adds a service and scrolls its card into view once it is listed", async () => {
    const { onAddService, cardProps, rerender } = setup({ selectedServiceId: "web" });

    await userEvent.click(screen.getByRole("button", { name: "Add service" }));
    rerender({ selectedServiceId: "db", services: [...defaultServices(), { service: service("db"), index: 3 }] });

    expect(onAddService).toHaveBeenCalled();
    expect(cardProps("db")).toMatchObject({ shouldScrollIntoView: true, isExpanded: true });
    expect(cardProps("web").shouldScrollIntoView).toBe(false);
  });

  it("removes the service of a card", () => {
    const { cardProps, onRemoveService } = setup({});

    act(() => cardProps("api").onRemove());

    expect(onRemoveService).toHaveBeenCalledWith("api");
  });

  it("hands each card its removal rule and lock", () => {
    const { cardProps } = setup({ canRemoveService: false, locked: "onchain" });

    expect(cardProps("web")).toMatchObject({ canRemove: false, locked: "onchain" });
  });

  it("disables adding a service while locked", () => {
    setup({ locked: "all" });

    expect(screen.getByRole("button", { name: "Add service" })).toBeDisabled();
  });

  function setup(input: { selectedServiceId?: string; canRemoveService?: boolean; locked?: CardProps["locked"]; cue?: ImageFieldCue }) {
    const ServiceCard = vi.fn((props: CardProps) => <div>{props.service.title}</div>);
    const onSelectService = vi.fn();
    const onRemoveService = vi.fn();
    const onAddService = vi.fn(() => "db");
    const stack = (overrides: { selectedServiceId?: string; services?: ComponentProps<typeof ServiceStack>["services"]; cue?: ImageFieldCue }) => (
      <ServiceStack
        services={overrides.services ?? defaultServices()}
        selectedServiceId={overrides.selectedServiceId ?? input.selectedServiceId ?? "web"}
        onSelectService={onSelectService}
        canRemoveService={input.canRemoveService ?? true}
        onRemoveService={onRemoveService}
        onAddService={onAddService}
        locked={input.locked}
        dependencies={{ ServiceCard, useImageFieldCue: () => ({ cue: overrides.cue ?? input.cue ?? null, onCueFollowed: vi.fn() }) }}
      />
    );
    const rendered = render(stack({}));

    return {
      ServiceCard,
      onSelectService,
      onRemoveService,
      onAddService,
      rerender: (overrides: Parameters<typeof stack>[0]) => rendered.rerender(stack(overrides)),
      cardProps: (serviceId: string) => ServiceCard.mock.calls.filter(([props]) => props.service.id === serviceId).at(-1)?.[0] as CardProps
    };
  }

  function setupWithImageFields() {
    const placement = { ...defaultPlacement(), id: "placement-1" };
    const values: SdlBuilderFormValuesType = { placements: [placement], services: [service("web"), service("api")], endpoints: [] };
    let raiseCue: (cue: ImageFieldCue) => void = () => undefined;
    const Harness = () => {
      const form = useForm<SdlBuilderFormValuesType>({ defaultValues: values });
      const [cue, setCue] = useState<ImageFieldCue | null>(null);
      const cueContext = useMemo(() => ({ cue, onCueFollowed: () => setCue(null) }), [cue]);
      raiseCue = setCue;
      return (
        <FormProvider {...form}>
          <ImageFieldCueProvider value={cueContext}>
            <ServiceStack
              services={values.services.map((stacked, index) => ({ service: stacked, index }))}
              selectedServiceId="api"
              onSelectService={vi.fn()}
              canRemoveService
              onRemoveService={vi.fn()}
              onAddService={vi.fn(() => "db")}
              dependencies={{ ...DEPENDENCIES, ServiceCard: ServiceCardWithImageSectionOnly }}
            />
          </ImageFieldCueProvider>
        </FormProvider>
      );
    };
    render(<Harness />);

    return { raiseCue: (cue: ImageFieldCue) => act(() => raiseCue(cue)) };
  }

  function ServiceCardWithImageSectionOnly(props: CardProps) {
    return <ServiceCard {...props} dependencies={{ ...SERVICE_CARD_DEPENDENCIES, HardwareSection: () => null, AdditionalSection: () => null }} />;
  }

  function defaultServices() {
    return [
      { service: service("web"), index: 0 },
      { service: service("api"), index: 2 }
    ];
  }

  function service(id: string): ServiceType {
    return { ...defaultService("placement-1", { title: id }), id };
  }
});
