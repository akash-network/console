import { describe, expect, it, vi } from "bun:test";

import type { AccountStatus } from "@src/types/user";
import type { BlockedAction } from "../../AvailabilityPane/AvailabilityPane";
import type { DeploymentResourceSegment } from "../../DeploymentResourceSummary/deploymentResources";
import { ProvidersSheetBar } from "./ProvidersSheetBar";

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { accountActionGatesFor } from "@tests/unit/accountActionGates";

describe(ProvidersSheetBar.name, () => {
  it("summarizes the deployment's resources on the button that shows the providers", () => {
    setup({
      segments: [
        { kind: "cpu", label: "1 vCPU" },
        { kind: "memory", label: "2 GB" },
        { kind: "storage", label: "1 GB" }
      ]
    });

    expect(screen.getByRole("button", { name: /show providers/i })).toHaveTextContent("Your deployment 1 vCPU · 2 GB · 1 GB Show providers");
  });

  it("asks to open the providers sheet from the summary", async () => {
    const { onSheetOpenChange } = setup({ isSheetOpen: false });

    await userEvent.click(screen.getByRole("button", { name: /show providers/i }));

    expect(onSheetOpenChange).toHaveBeenCalledWith(true);
  });

  it("shows the providers in a sheet while it is open", () => {
    setup({ isSheetOpen: true });

    expect(within(screen.getByRole("dialog", { name: "Providers" })).getByText("providers pane")).toBeInTheDocument();
  });

  it("keeps the providers out of the page while the sheet is closed", () => {
    setup({ isSheetOpen: false });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("providers pane")).not.toBeInTheDocument();
  });

  it("asks to close the sheet from its handle", async () => {
    const { onSheetOpenChange } = setup({ isSheetOpen: true });

    await userEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(onSheetOpenChange).toHaveBeenCalledWith(false);
  });

  it("chooses a provider from the bar", async () => {
    const { onChooseProvider } = setup({ isChooseProviderDisabled: false });

    await userEvent.click(screen.getByRole("button", { name: "Choose a provider" }));

    expect(onChooseProvider).toHaveBeenCalled();
  });

  it("holds the provider choice back with the reason while something blocks it, and still reports the click", async () => {
    const { onChooseProvider } = setup({ blockedReason: "1 required field is empty" });
    const choose = screen.getByRole("button", { name: "Choose a provider" });

    expect(choose).toHaveAttribute("aria-disabled", "true");
    expect(choose).toHaveAccessibleDescription("1 required field is empty");
    expect(choose).toHaveClass("aria-[disabled='true']:pointer-events-auto");
    expect(choose).not.toHaveClass("aria-[disabled='true']:pointer-events-none");
    expect(screen.getByText("1 required field is empty")).toBeInTheDocument();

    await userEvent.click(choose);

    expect(onChooseProvider).toHaveBeenCalled();
  });

  it("offers the way past a block beside its reason", async () => {
    const onAddKey = vi.fn();
    setup({ blockedReason: "Your VM needs an SSH key before you can choose a provider.", blockedAction: { label: "Add SSH key", onClick: onAddKey } });

    await userEvent.click(screen.getByRole("button", { name: "Add SSH key" }));

    expect(onAddKey).toHaveBeenCalledTimes(1);
  });

  it("offers no way past a block that has none", () => {
    setup({ blockedReason: "1 required field is empty" });

    expect(screen.queryByRole("button", { name: "Add SSH key" })).not.toBeInTheDocument();
  });

  it("offers the provider choice as before while nothing blocks it", () => {
    setup({});
    const choose = screen.getByRole("button", { name: "Choose a provider" });

    expect(choose).not.toHaveAttribute("aria-disabled");
    expect(choose).not.toHaveAttribute("aria-describedby");
  });

  it("holds the provider choice while it is unavailable", () => {
    setup({ isChooseProviderDisabled: true });

    expect(screen.getByRole("button", { name: "Choose a provider" })).toBeDisabled();
  });

  it("keeps a suspended user from choosing a provider", async () => {
    const { onChooseProvider } = setup({ accountStatus: "suspended" });

    await userEvent.click(screen.getByRole("button", { name: /choose a provider/i }));

    expect(screen.getByRole("button", { name: /choose a provider/i })).toBeDisabled();
    expect(onChooseProvider).not.toHaveBeenCalled();
  });

  it("keeps pointer events off a suspended user's provider choice while nothing blocks it", () => {
    setup({ accountStatus: "suspended" });

    expect(screen.getByRole("button", { name: /choose a provider/i })).not.toHaveClass("aria-[disabled='true']:pointer-events-auto");
  });

  function setup(input: {
    segments?: DeploymentResourceSegment[];
    isSheetOpen?: boolean;
    isChooseProviderDisabled?: boolean;
    blockedReason?: string;
    blockedAction?: BlockedAction;
    accountStatus?: AccountStatus;
  }) {
    const onSheetOpenChange = vi.fn();
    const onChooseProvider = vi.fn();
    render(
      <ProvidersSheetBar
        isSheetOpen={input.isSheetOpen ?? false}
        onSheetOpenChange={onSheetOpenChange}
        sheet={<p>providers pane</p>}
        isChooseProviderDisabled={input.isChooseProviderDisabled ?? false}
        onChooseProvider={onChooseProvider}
        blockedReason={input.blockedReason}
        blockedAction={input.blockedAction}
        dependencies={{
          useDeploymentResourceSummary: () => input.segments ?? [{ kind: "cpu", label: "1 vCPU" }],
          AccountSpendGate: accountActionGatesFor(input.accountStatus ?? "active").AccountSpendGate
        }}
      />
    );
    return { onSheetOpenChange, onChooseProvider };
  }
});
