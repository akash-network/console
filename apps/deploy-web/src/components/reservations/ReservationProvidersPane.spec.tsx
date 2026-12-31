import { describe, expect, it, vi } from "vitest";

import type { AccountStatus } from "@src/types/user";
import type { FittingProvider, ReservedProviderPick } from "./ReservationDeployContext";
import { ReservationProvidersPane } from "./ReservationProvidersPane";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";

describe(ReservationProvidersPane.name, () => {
  it("counts the reserved providers that can run the request and lists each with its free GPUs", () => {
    setup({ providers: [FIRST, { ...SECOND, fits: false }], request: { units: 2, models: ["h100"], serviceModels: [["h100"]], serviceVendors: [[]] } });

    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("of your 2 reserved providers can run 2× H100")).toBeInTheDocument();
    expect(screen.getByText("8 of 8 H100 free")).toBeInTheDocument();
    expect(screen.getByText("Can't run this here")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /akash1second/ })).toBeDisabled();
    expect(screen.getByText("Preview data")).toBeInTheDocument();
  });

  it("describes a request without GPUs and a single provider", () => {
    setup({ providers: [FIRST], request: { units: 0, models: [], serviceModels: [], serviceVendors: [] } });

    expect(screen.getByText("of your 1 reserved provider can run this deployment")).toBeInTheDocument();
  });

  it("names any GPU when the request has no model", () => {
    setup({ providers: [FIRST], request: { units: 3, models: [], serviceModels: [], serviceVendors: [] } });

    expect(screen.getByText("of your 1 reserved provider can run 3× GPU")).toBeInTheDocument();
  });

  it("marks the provider picked for the user and explains why", () => {
    setup({ providers: [FIRST, { ...SECOND, fits: false }], picked: FIRST, isAutoPicked: true });

    expect(screen.getByText("Picked for you")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /akash1first/ })).toBeChecked();
    expect(screen.getByText("Only akash1first can run this in your reservation, so it's chosen for you.")).toBeInTheDocument();
    expect(screen.getByText("Deploy on akash1first")).toBeInTheDocument();
  });

  it("names the reserved providers by their host once the provider list answers", () => {
    setup({ providers: [FIRST, { ...SECOND, fits: false }], picked: FIRST, isAutoPicked: true, names: { [FIRST.address]: "provider.dallas.example" } });

    expect(screen.getByRole("radio", { name: /provider\.dallas\.example/ })).toBeChecked();
    expect(screen.getByText("Only provider.dallas.example can run this in your reservation, so it's chosen for you.")).toBeInTheDocument();
    expect(screen.getByText("Deploy on provider.dallas.example")).toBeInTheDocument();
  });

  it("asks to pick when several providers fit, and reports the choice", async () => {
    const { choose } = setup({ providers: [FIRST, SECOND] });

    expect(screen.getByText("Pick where it runs. Every provider in your reservation costs the same.")).toBeInTheDocument();
    expect(screen.getByText("Pick a provider")).toBeInTheDocument();
    expect(screen.queryByText("Picked for you")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();

    await userEvent.click(screen.getByRole("radio", { name: /akash1second/ }));
    expect(choose).toHaveBeenCalledWith("akash1second");
  });

  it("says when no reserved provider can run it", () => {
    setup({ providers: [{ ...FIRST, fits: false }] });

    expect(screen.getByText(/None of your reserved providers can run this/)).toBeInTheDocument();
  });

  it("deploys on the picked provider once the configuration is ready", async () => {
    const { onDeploy } = setup({ providers: [FIRST], picked: FIRST });

    expect(screen.getByText("Deploy asks this provider for a bid and picks it. It pays as usual until reservation billing is live.")).toBeInTheDocument();
    expect(screen.getByText("From your reservation")).toBeInTheDocument();
    expect(screen.queryByText(/no bidding/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));
    expect(onDeploy).toHaveBeenCalled();
  });

  it("holds the deploy while the configuration is incomplete or deploying is disabled", () => {
    setup({ providers: [FIRST], picked: FIRST, isReady: false });
    expect(screen.getByText("Add a container image and hardware to every service to deploy.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
  });

  it("holds the deploy while disabled", () => {
    setup({ providers: [FIRST], picked: FIRST, isDeployDisabled: true });
    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
  });

  it("shows why the deploy is blocked", () => {
    setup({ providers: [FIRST], picked: FIRST, blockedReason: "Add an SSH key first" });
    expect(screen.getByText("Add an SSH key first")).toBeInTheDocument();
  });

  it("offers the action that clears the block", async () => {
    const onClick = vi.fn();
    setup({ providers: [FIRST], picked: FIRST, blockedReason: "Add an SSH key first", blockedAction: { label: "Add SSH key", onClick } });

    await userEvent.click(screen.getByRole("button", { name: "Add SSH key" }));
    expect(onClick).toHaveBeenCalled();
  });

  it("keeps a suspended account from deploying", async () => {
    const { onDeploy } = setup({ providers: [FIRST], picked: FIRST, accountStatus: "suspended" });

    await userEvent.click(screen.getByRole("button", { name: "Deploy" }));

    expect(screen.getByRole("button", { name: "Deploy" })).toBeDisabled();
    expect(onDeploy).not.toHaveBeenCalled();
  });

  function setup(input: {
    names?: Record<string, string>;
    providers: FittingProvider[];
    picked?: FittingProvider;
    isAutoPicked?: boolean;
    request?: ReservedProviderPick["request"];
    isReady?: boolean;
    isDeployDisabled?: boolean;
    blockedReason?: string;
    blockedAction?: { label: string; onClick: () => void };
    accountStatus?: AccountStatus;
  }) {
    const choose = vi.fn();
    const onDeploy = vi.fn();
    render(
      <ReservationProvidersPane
        pick={{
          providers: input.providers,
          picked: input.picked,
          isAutoPicked: input.isAutoPicked ?? false,
          request: input.request ?? { units: 1, models: [], serviceModels: [], serviceVendors: [] },
          choose
        }}
        isReady={input.isReady ?? true}
        isDeployDisabled={input.isDeployDisabled ?? false}
        onDeploy={onDeploy}
        blockedReason={input.blockedReason}
        blockedAction={input.blockedAction}
        dependencies={{
          AccountSpendGate: accountActionGatesFor(input.accountStatus ?? "active").AccountSpendGate,
          useReservedProviderNames: () => ({ name: address => input.names?.[address] ?? address, provider: () => undefined })
        }}
      />
    );
    return { choose, onDeploy };
  }
});

const FIRST: FittingProvider = {
  reservationId: "r1",
  address: "akash1first",
  gpuModel: "H100",
  reserved: 8,
  free: 8,
  features: ["GPU interconnect", "Persistent storage"],
  fits: true
};

const SECOND: FittingProvider = { ...FIRST, reservationId: "r2", address: "akash1second", gpuModel: "A100", reserved: 2, free: 2 };
