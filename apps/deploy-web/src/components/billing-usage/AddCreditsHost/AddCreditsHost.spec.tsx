import { createStore, Provider as JotaiProvider } from "jotai";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { StripeService } from "@src/services/stripe/stripe.service";
import type { AddCreditsRequest } from "@src/store/addCreditsStore";
import { addCreditsRequestAtom } from "@src/store/addCreditsStore";
import type { DEPENDENCIES } from "./AddCreditsHost";
import { AddCreditsHost } from "./AddCreditsHost";

import { act, render, screen } from "@testing-library/react";

describe("AddCreditsHost", () => {
  it("loads Stripe ahead of the sheet for a signed-in user, so the card form does not wait for it", () => {
    const { stripeService } = setup({ isSignedIn: true });

    expect(stripeService.load).toHaveBeenCalledOnce();
  });

  it("does not load Stripe before anyone is signed in", () => {
    const { stripeService } = setup({ isSignedIn: false });

    expect(stripeService.load).not.toHaveBeenCalled();
  });

  it("keeps the sheet closed until something requests credits", () => {
    setup();

    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-open", "false");
  });

  it("opens the sheet on the requested tab, with the requested description and context", () => {
    const { open } = setup();

    open({ initialTab: "coupon", description: "Redeem your hackathon coupon.", context: "hackathon" });

    const sheet = screen.getByTestId("add-credits-sheet");
    expect(sheet).toHaveAttribute("data-open", "true");
    expect(sheet).toHaveAttribute("data-tab", "coupon");
    expect(sheet).toHaveAttribute("data-context", "hackathon");
    expect(sheet).toHaveTextContent("Redeem your hackathon coupon.");
  });

  it("falls back to the purchase tab and leaves the copy to the sheet's neutral default for a request that names neither", () => {
    const AddCreditsSheet = vi.fn<typeof DEPENDENCIES.AddCreditsSheet>(() => <div />);
    const { open } = setup({ AddCreditsSheet });

    open({});

    const sheetProps = AddCreditsSheet.mock.calls.at(-1)![0];
    expect(sheetProps.open).toBe(true);
    expect(sheetProps.initialTab).toBe("purchase");
    expect(sheetProps.description).toBeUndefined();
  });

  it("clears the request when the sheet is dismissed, so the same call site can reopen it", () => {
    const { open, store } = setup();
    open({ context: "review_funding_impact" });

    act(() => screen.getByRole("button", { name: "close" }).click());

    expect(store.get(addCreditsRequestAtom)).toBeNull();
    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-open", "false");
  });

  it("clears the request once the sheet's own confirmation of a purchase is dismissed", () => {
    const { open, store } = setup();
    open({ context: "review_funding_impact" });

    act(() => screen.getByRole("button", { name: "done" }).click());

    expect(store.get(addCreditsRequestAtom)).toBeNull();
    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-open", "false");
  });

  it("clears the request when a coupon is redeemed instead", () => {
    const { open, store } = setup();
    open({ initialTab: "coupon" });

    act(() => screen.getByRole("button", { name: "redeemed" }).click());

    expect(store.get(addCreditsRequestAtom)).toBeNull();
    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-open", "false");
  });

  it("sizes the sheet's amounts to the deployment the credits are for", () => {
    const AddCreditsSheet = vi.fn((_props: Parameters<typeof DEPENDENCIES.AddCreditsSheet>[0]) => <></>);
    const { open } = setup({ AddCreditsSheet });

    open({ deploymentDailyCostUsd: 12 });

    expect(AddCreditsSheet.mock.lastCall?.[0]).toMatchObject({ open: true, deploymentDailyCostUsd: 12 });
  });

  it("tells the sheet which locked GPU it was opened over", () => {
    const AddCreditsSheet = vi.fn((_props: Parameters<typeof DEPENDENCIES.AddCreditsSheet>[0]) => <></>);
    const { open } = setup({ AddCreditsSheet });

    open({ trialGpu: { hourlyPriceUsd: 1.5 } });

    expect(AddCreditsSheet.mock.lastCall?.[0]).toMatchObject({ open: true, trialGpu: { hourlyPriceUsd: 1.5 } });
  });

  it("tells the sheet when no provider can host the configuration it was opened from", () => {
    const AddCreditsSheet = vi.fn((_props: Parameters<typeof DEPENDENCIES.AddCreditsSheet>[0]) => <></>);
    const { open } = setup({ AddCreditsSheet });

    open({ isUnhostable: true });

    expect(AddCreditsSheet.mock.lastCall?.[0]).toMatchObject({ open: true, isUnhostable: true });
  });

  it("lets the call site pick up where the user left off once a purchase is confirmed", () => {
    const { open } = setup();
    const onCreditsAdded = vi.fn();
    open({ context: "configure_quotes_needs_funds", onCreditsAdded });

    act(() => screen.getByRole("button", { name: "done" }).click());

    expect(onCreditsAdded).toHaveBeenCalledTimes(1);
  });

  it("leaves the call site alone after a coupon, whose credits can still be settling when the sheet closes", () => {
    const { open } = setup();
    const onCreditsAdded = vi.fn();
    open({ initialTab: "coupon", onCreditsAdded });

    act(() => screen.getByRole("button", { name: "redeemed" }).click());

    expect(onCreditsAdded).not.toHaveBeenCalled();
  });

  it("leaves the call site alone when the sheet is dismissed without adding credits", () => {
    const { open } = setup();
    const onCreditsAdded = vi.fn();
    open({ onCreditsAdded });

    act(() => screen.getByRole("button", { name: "close" }).click());

    expect(onCreditsAdded).not.toHaveBeenCalled();
  });

  it("names the step after the payment confirmation when the call site asks", () => {
    const { open } = setup();

    open({ nextStepLabel: "Continue to deploy" });

    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-next-step", "Continue to deploy");
  });

  it("suggests a first deployment for a request that names no next step of its own", () => {
    const { open } = setup();

    open({});

    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-suggest-first-deployment", "true");
  });

  it("leaves the next step to a call site that names its own", () => {
    const { open } = setup();

    open({ nextStepLabel: "Continue to deploy" });

    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-suggest-first-deployment", "false");
  });

  it("does not suggest a first deployment to a call site that interrupts a task", () => {
    const { open } = setup();

    open({ context: "review_funding_impact", suggestFirstDeployment: false });

    expect(screen.getByTestId("add-credits-sheet")).toHaveAttribute("data-suggest-first-deployment", "false");
  });

  function setup(input?: { AddCreditsSheet?: typeof DEPENDENCIES.AddCreditsSheet; isSignedIn?: boolean }) {
    const store = createStore();
    const stripeService = mock<StripeService>();
    const useServices: typeof DEPENDENCIES.useServices = () => mock<ReturnType<typeof DEPENDENCIES.useServices>>({ stripeService });
    const useUser: typeof DEPENDENCIES.useUser = () =>
      mock<ReturnType<typeof DEPENDENCIES.useUser>>({ user: input?.isSignedIn === false ? undefined : { id: "user-1" } });
    const AddCreditsSheet: typeof DEPENDENCIES.AddCreditsSheet = ({
      open,
      onOpenChange,
      onDone,
      onRedeemed,
      initialTab,
      description,
      context,
      nextStepLabel,
      suggestFirstDeployment
    }) => (
      <div
        data-testid="add-credits-sheet"
        data-open={open}
        data-tab={initialTab}
        data-context={context}
        data-next-step={nextStepLabel}
        data-suggest-first-deployment={String(suggestFirstDeployment)}
      >
        {description}
        <button onClick={() => onOpenChange(false)}>close</button>
        <button onClick={() => onDone(100, 10)}>done</button>
        <button onClick={() => onRedeemed?.()}>redeemed</button>
      </div>
    );

    render(
      <JotaiProvider store={store}>
        <AddCreditsHost dependencies={{ AddCreditsSheet: input?.AddCreditsSheet ?? AddCreditsSheet, useServices, useUser }} />
      </JotaiProvider>
    );

    return { store, stripeService, open: (request: AddCreditsRequest) => act(() => store.set(addCreditsRequestAtom, request)) };
  }
});
