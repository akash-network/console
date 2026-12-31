import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "./DisconnectCloudflareDialog";
import { DisconnectCloudflareDialog } from "./DisconnectCloudflareDialog";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe(DisconnectCloudflareDialog.name, () => {
  it("says the token has to be deleted on Cloudflare too", () => {
    setup({});

    expect(screen.getByRole("dialog", { name: "Disconnect Cloudflare?" })).toHaveAccessibleDescription(/keeps working until you also delete it on Cloudflare/);
    expect(screen.getByRole("link", { name: "delete it on Cloudflare" })).toHaveAttribute("href", "https://dash.cloudflare.com/profile/api-tokens");
  });

  it("has nothing left to delete on Cloudflare for an authorization", () => {
    setup({ method: "authorization" });

    expect(screen.getByRole("dialog")).toHaveAccessibleDescription("Console deletes its access to your Cloudflare account and stops updating your domains.");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("disconnects once confirmed", async () => {
    const { user, disconnect, onClose, enqueueSnackbar } = setup({});
    disconnect.mockImplementation((input, options) => {
      options?.onSuccess?.(undefined, input, undefined);
      options?.onSettled?.(undefined, null, input, undefined);
    });

    await user.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(titleOf(enqueueSnackbar)).toBe("Cloudflare disconnected");
    expect(onClose).toHaveBeenCalled();
  });

  it("reports a failure", async () => {
    const { user, disconnect, enqueueSnackbar } = setup({});
    disconnect.mockImplementation((input, options) => options?.onError?.(new Error("boom"), input, undefined));

    await user.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(titleOf(enqueueSnackbar)).toBe("Couldn't disconnect Cloudflare");
  });

  it("keeps the connection on Cancel", async () => {
    const { user, disconnect, onClose } = setup({});

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("stays open on Escape while disconnecting", async () => {
    const { user, onClose } = setup({ isPending: true });

    await user.keyboard("{Escape}");

    expect(onClose).not.toHaveBeenCalled();
  });

  function titleOf(enqueueSnackbar: ReturnType<typeof vi.fn>): string | undefined {
    return enqueueSnackbar.mock.lastCall?.[0].props.title;
  }

  function setup(input: { method?: "authorization" | "api_token"; isPending?: boolean }) {
    const disconnect = vi.fn<ReturnType<typeof DEPENDENCIES.useDisconnectCloudflareMutation>["mutate"]>();
    const enqueueSnackbar = vi.fn();
    const onClose = vi.fn();
    const dependencies: typeof DEPENDENCIES = {
      useDisconnectCloudflareMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useDisconnectCloudflareMutation>>({ mutate: disconnect, isPending: input.isPending ?? false }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    };
    render(<DisconnectCloudflareDialog method={input.method ?? "api_token"} onClose={onClose} dependencies={dependencies} />);

    return { user: userEvent.setup(), disconnect, enqueueSnackbar, onClose };
  }
});
