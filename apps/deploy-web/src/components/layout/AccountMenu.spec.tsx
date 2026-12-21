import { mock } from "@akashnetwork/dev-config/test/mock";
import { describe, expect, it, vi } from "bun:test";

import type { AuthService } from "@src/services/auth/auth/auth.service";
import type { DEPENDENCIES } from "./AccountMenu";
import { AccountMenu } from "./AccountMenu";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestContainerProvider } from "@tests/unit/TestContainerProvider";

describe(AccountMenu.name, () => {
  it("renders the spinner while loading", () => {
    setup({ isLoading: true });

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /account menu/i })).not.toBeInTheDocument();
  });

  it("renders the user's initial when signed in", () => {
    setup({ username: "alice" });

    const trigger = screen.getByRole("button", { name: /account menu/i });
    expect(trigger).toHaveTextContent("A");
  });

  it("opens the menu on click and shows signed-in items", async () => {
    setup({ username: "alice" });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.getByText("Profile Settings")).toBeInTheDocument();
    expect(screen.getByText("API Keys")).toBeInTheDocument();
    expect(screen.getByText("Favorites")).toBeInTheDocument();
    expect(screen.getByText("Logout")).toBeInTheDocument();
    expect(screen.queryByText("Sign in")).not.toBeInTheDocument();
  });

  it("opens the menu on click and shows signed-out items", async () => {
    setup({ username: undefined });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    expect(await screen.findByText("Sign in")).toBeInTheDocument();
    expect(screen.getByText("Sign up")).toBeInTheDocument();
    expect(screen.queryByText("Profile Settings")).not.toBeInTheDocument();
  });

  it("shows the user's capitalised initial next to their name in the menu", async () => {
    setup({ username: "alice" });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    expect(await screen.findByRole("menuitem", { name: /alice/ })).toHaveTextContent("Aalice");
  });

  it.each([
    { item: "Profile Settings", path: "/user/settings" },
    { item: "API Keys", path: "/user/api-keys" },
    { item: "Templates", path: "/profile/alice" },
    { item: "Favorites", path: "/user/settings/favorites" },
    { item: "Billing & Usage", path: "/billing" }
  ])("navigates to $path when $item is selected", async ({ item, path }) => {
    const { push } = setup({ username: "alice", userId: "user-1" });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));
    await userEvent.click(await screen.findByText(item));

    expect(push).toHaveBeenCalledWith(path);
  });

  it("calls authService.logout when Logout is selected", async () => {
    const { authService } = setup({ username: "bob" });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));
    await userEvent.click(await screen.findByText("Logout"));

    expect(authService.logout).toHaveBeenCalledTimes(1);
  });

  it("shows only Logout in the minimal variant when signed in", async () => {
    setup({ username: "erin", userId: "user-1", minimal: true });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    expect(await screen.findByText("Logout")).toBeInTheDocument();
    expect(screen.queryByText("erin")).not.toBeInTheDocument();
    expect(screen.queryByText("Profile Settings")).not.toBeInTheDocument();
    expect(screen.queryByText("API Keys")).not.toBeInTheDocument();
    expect(screen.queryByText("Favorites")).not.toBeInTheDocument();
    expect(screen.queryByText("Billing & Usage")).not.toBeInTheDocument();
  });

  it("calls authService.logout from the minimal variant", async () => {
    const { authService } = setup({ username: "frank", minimal: true });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));
    await userEvent.click(await screen.findByText("Logout"));

    expect(authService.logout).toHaveBeenCalledTimes(1);
  });

  it("shows Billing & Usage when a userId is present", async () => {
    setup({
      username: "carol",
      userId: "user-1"
    });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    expect(await screen.findByText("Billing & Usage")).toBeInTheDocument();
  });

  it("hides Billing & Usage when there is no userId", async () => {
    setup({
      username: "dan"
    });

    await userEvent.click(screen.getByRole("button", { name: /account menu/i }));

    await screen.findByText("Logout");
    expect(screen.queryByText("Billing & Usage")).not.toBeInTheDocument();
  });

  function setup(input: { isLoading?: boolean; username?: string; userId?: string; minimal?: boolean }) {
    const push = vi.fn();
    const authService = mock<AuthService>();

    const dependencies: typeof DEPENDENCIES = {
      useCustomUser: () =>
        mock<ReturnType<typeof DEPENDENCIES.useCustomUser>>({
          user: input.username ? { username: input.username, userId: input.userId } : undefined,
          isLoading: input.isLoading ?? false
        }),
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ push })
    };

    render(
      <TestContainerProvider services={{ authService: () => authService }}>
        <AccountMenu dependencies={dependencies} minimal={input.minimal} />
      </TestContainerProvider>
    );

    return { authService, push };
  }
});
