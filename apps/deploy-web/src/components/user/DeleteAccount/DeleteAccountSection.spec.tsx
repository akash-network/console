import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { DeleteAccountSection, DEPENDENCIES } from "./DeleteAccountSection";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(DeleteAccountSection.name, () => {
  it("stays hidden when the profile has no email to send the confirmation link to", () => {
    setup({ email: null });

    expect(screen.queryByRole("button", { name: "Delete account" })).not.toBeInTheDocument();
  });

  it("offers account deletion under Danger zone", () => {
    setup({});

    expect(screen.getByRole("region", { name: "Danger zone" })).toContainElement(screen.getByRole("button", { name: "Delete account" }));
  });

  it("opens the deletion dialog for the user's email and reports it", async () => {
    const { user, DeleteAccountDialog, analyticsService } = setup({});
    expect(DeleteAccountDialog).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete account" }));

    expect(DeleteAccountDialog.mock.lastCall?.[0]).toEqual(expect.objectContaining({ email: "jane@example.com" }));
    expect(analyticsService.track).toHaveBeenCalledWith("account_deletion_modal_opened", { category: "user", label: "Open delete account dialog" });
  });

  it("closes the dialog when it asks to", async () => {
    const { user, DeleteAccountDialog } = setup({});
    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const renderCount = DeleteAccountDialog.mock.calls.length;

    act(() => DeleteAccountDialog.mock.lastCall?.[0].onClose());

    expect(screen.queryByText("delete account dialog")).not.toBeInTheDocument();
    expect(DeleteAccountDialog.mock.calls.length).toBe(renderCount);
  });

  function setup(input: { email?: string | null }) {
    const analyticsService = mock<AnalyticsService>();
    const DeleteAccountDialog = vi.fn<typeof DEPENDENCIES.DeleteAccountDialog>(() => <div>delete account dialog</div>);
    const email = "email" in input ? input.email : "jane@example.com";

    render(
      <TestContainerProvider services={{ analyticsService: () => analyticsService }}>
        <DeleteAccountSection email={email} dependencies={MockComponents(DEPENDENCIES, { DeleteAccountDialog })} />
      </TestContainerProvider>
    );

    return { user: userEvent.setup(), DeleteAccountDialog, analyticsService };
  }
});
