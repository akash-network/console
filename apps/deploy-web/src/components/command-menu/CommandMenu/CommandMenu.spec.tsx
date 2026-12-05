import React from "react";
import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";
import type { AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

import type { AnalyticsService } from "@src/services/analytics/analytics.service";
import { COMMAND_PAGES, DEPLOYMENT_START_COMMANDS } from "../commandMenuCatalog";
import { CommandMenuDialog } from "../CommandMenuDialog/CommandMenuDialog";
import { ShortcutsSheet } from "../ShortcutsSheet/ShortcutsSheet";
import type { GlobalShortcutHandlers } from "../useGlobalShortcuts";
import type { DEPENDENCIES } from "./CommandMenu";
import { CommandMenu } from "./CommandMenu";

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(CommandMenu.name, () => {
  it("starts with the menu and the shortcuts sheet closed", () => {
    setup();

    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();
  });

  it("opens from the trigger and records it", async () => {
    const { analyticsService } = setup();

    await userEvent.click(screen.getByRole("button", { name: "Open command menu" }));

    expect(screen.getByRole("dialog", { name: "Command menu" })).toBeInTheDocument();
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_opened", { via: "button" });
  });

  it("opens from the shortcut and records it", () => {
    const { analyticsService, press } = setup();

    press(handlers => handlers.onToggleMenu());

    expect(screen.getByRole("dialog", { name: "Command menu" })).toBeInTheDocument();
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_opened", { via: "shortcut" });
  });

  it("closes on a second shortcut without recording another opening", () => {
    const { analyticsService, press } = setup();

    press(handlers => handlers.onToggleMenu());
    press(handlers => handlers.onToggleMenu());

    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
    expect(analyticsService.track).toHaveBeenCalledTimes(1);
  });

  it("closes when the dialog asks to", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Open command menu" }));

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
  });

  it("starts a deployment from its key and records it", () => {
    const { analyticsService, startDeployment, press } = setup();

    press(handlers => handlers.onStartDeployment(DEPLOYMENT_START_COMMANDS[1]));

    expect(startDeployment).toHaveBeenCalledWith("container");
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_action_ran", { action: "new_container", via: "shortcut" });
  });

  it("goes to a page from its keys and records it", () => {
    const { analyticsService, push, press } = setup();

    press(handlers => handlers.onGoTo(COMMAND_PAGES[3]));

    expect(push).toHaveBeenCalledWith("/billing");
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_action_ran", { action: "go_to_billing", via: "shortcut" });
  });

  it("opens the shortcuts sheet from its key and records it", () => {
    const { analyticsService, press } = setup();

    press(handlers => handlers.onShowShortcuts());

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_action_ran", { action: "keyboard_shortcuts", via: "shortcut" });
  });

  it("swaps the menu for the shortcuts sheet without recording the menu's own run again", async () => {
    const { analyticsService } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Open command menu" }));

    await userEvent.click(screen.getByRole("button", { name: "Show shortcuts" }));

    expect(screen.queryByRole("dialog", { name: "Command menu" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(analyticsService.track).not.toHaveBeenCalledWith("command_menu_action_ran", expect.anything());
  });

  it("closes the shortcuts sheet when the menu opens", () => {
    const { press } = setup();
    press(handlers => handlers.onShowShortcuts());

    press(handlers => handlers.onToggleMenu());

    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Command menu" })).toBeInTheDocument();
  });

  it("closes the shortcuts sheet when it asks to", async () => {
    const { press } = setup();
    press(handlers => handlers.onShowShortcuts());

    await userEvent.click(screen.getByRole("button", { name: "Close sheet" }));

    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();
  });

  it("returns the focus to the trigger once the shortcuts sheet opened from the menu closes", async () => {
    setup({ hasRealPanels: true });
    const trigger = screen.getByRole("button", { name: "Open command menu" });
    await userEvent.click(trigger);

    await userEvent.click(screen.getByRole("option", { name: "Keyboard shortcuts" }));
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("returns the focus to where it was once the menu that replaced the shortcuts sheet closes", async () => {
    const { press } = setup({ hasRealPanels: true });
    const trigger = screen.getByRole("button", { name: "Open command menu" });
    trigger.focus();

    press(handlers => handlers.onShowShortcuts());
    press(handlers => handlers.onToggleMenu());
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus());
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("opens the assistant from its shortcut and records it", () => {
    const { analyticsService, press, onOpenAssistant } = setup({ withAssistant: true });

    press(handlers => handlers.onOpenAssistant!());

    expect(onOpenAssistant).toHaveBeenCalledTimes(1);
    expect(analyticsService.track).toHaveBeenCalledWith("command_menu_action_ran", { action: "open_assistant", via: "shortcut" });
  });

  it("binds no assistant shortcut while the assistant is off", () => {
    const { handlers, ShortcutsSheetMock } = setup({});

    expect(handlers().onOpenAssistant).toBeUndefined();
    expect(ShortcutsSheetMock).toHaveBeenLastCalledWith(expect.objectContaining({ hasAssistant: false }), expect.anything());
  });

  it("lists the assistant shortcut in the shortcuts sheet while it is on", () => {
    const { ShortcutsSheetMock } = setup({ withAssistant: true });

    expect(ShortcutsSheetMock).toHaveBeenLastCalledWith(expect.objectContaining({ hasAssistant: true }), expect.anything());
  });

  function setup(input: { hasRealPanels?: boolean; withAssistant?: boolean } = {}) {
    const analyticsService = mock<AnalyticsService>();
    const push = vi.fn();
    const startDeployment = vi.fn(async () => undefined);
    let handlers: GlobalShortcutHandlers | undefined;
    const onOpenAssistant = input.withAssistant ? vi.fn() : undefined;
    const ShortcutsSheetMock = vi.fn<typeof DEPENDENCIES.ShortcutsSheet>(({ isOpen, onOpenChange }) => (
      <>
        {isOpen && (
          <div role="dialog" aria-label="Keyboard shortcuts">
            <button type="button" onClick={() => onOpenChange(false)}>
              Close sheet
            </button>
          </div>
        )}
      </>
    ));

    const dependencies: typeof DEPENDENCIES = {
      CommandMenuTrigger: ({ onClick }) => (
        <button type="button" onClick={onClick}>
          Open command menu
        </button>
      ),
      CommandMenuDialog: ({ isOpen, onOpenChange, onShowShortcuts }) => (
        <>
          {isOpen && (
            <div role="dialog" aria-label="Command menu">
              <button type="button" onClick={() => onOpenChange(false)}>
                Dismiss
              </button>
              <button type="button" onClick={onShowShortcuts}>
                Show shortcuts
              </button>
            </div>
          )}
        </>
      ),
      ShortcutsSheet: ShortcutsSheetMock,
      ...(input.hasRealPanels && {
        CommandMenuDialog: props => (
          <CommandMenuDialog
            {...props}
            dependencies={{
              useCommandMenuItems: ({ onShowShortcuts }) => [
                {
                  key: "actions",
                  label: "Actions",
                  items: [{ id: "action-keyboard-shortcuts", label: "Keyboard shortcuts", action: "keyboard_shortcuts", run: onShowShortcuts }]
                }
              ]
            }}
          />
        ),
        ShortcutsSheet
      }),
      useGlobalShortcuts: nextHandlers => {
        handlers = nextHandlers;
      },
      useStartDeployment: () => startDeployment,
      useRouter: () => mock<AppRouterInstance>({ push })
    };

    render(
      <TestContainerProvider services={{ analyticsService: () => analyticsService }}>
        <CommandMenu onOpenAssistant={onOpenAssistant} dependencies={dependencies} />
      </TestContainerProvider>
    );

    const press = (run: (handlers: GlobalShortcutHandlers) => void) => act(() => run(handlers as GlobalShortcutHandlers));

    return { analyticsService, push, startDeployment, press, onOpenAssistant, ShortcutsSheetMock, handlers: () => handlers as GlobalShortcutHandlers };
  }
});
