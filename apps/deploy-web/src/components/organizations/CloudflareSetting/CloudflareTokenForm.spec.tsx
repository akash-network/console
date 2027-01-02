import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import type { DEPENDENCIES } from "./CloudflareTokenForm";
import { CloudflareTokenForm } from "./CloudflareTokenForm";
import { NEW_CLOUDFLARE_TOKEN_URL } from "./cloudflareTokenUrl";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const TOKEN = "cfut_placeholder_token_for_tests";

describe(CloudflareTokenForm.name, () => {
  it("opens Cloudflare's token form in a new tab and asks for specific domains", () => {
    setup({});

    const link = screen.getByRole("link", { name: "Create token" });
    expect(link).toHaveAttribute("href", NEW_CLOUDFLARE_TOKEN_URL);
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText(/include only the domains your deployments use/)).toBeInTheDocument();
  });

  it("keeps the token off the screen, out of saved passwords and out of session replays", () => {
    setup({});

    const input = screen.getByLabelText("API token");
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("autocomplete", "new-password");
    expect(input).toHaveClass("amp-mask");
  });

  it("connects with the token, trimmed, and closes", async () => {
    const { user, connect, onClose, enqueueSnackbar } = setup({});
    connect.mockImplementation((input, options) => options?.onSuccess?.({ data: mock<CloudflareConnection>() }, input, undefined));

    await user.type(screen.getByLabelText("API token"), ` ${TOKEN} `);
    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(connect).toHaveBeenCalledWith({ data: { token: TOKEN } }, expect.anything());
    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.objectContaining({ props: expect.objectContaining({ title: "Cloudflare connected" }) }),
      expect.anything()
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("sends nothing that can't be a token", async () => {
    const { user, connect } = setup({});

    await user.type(screen.getByLabelText("API token"), "not a token{Enter}");

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByLabelText("API token")).toHaveAccessibleDescription("This doesn't look like a Cloudflare API token.");
  });

  it("shows why the api refused the token until another is typed", async () => {
    const { user, connect, onClose } = setup({});
    connect.mockImplementation((input, options) => options?.onError?.(new ApiError(422, { message: "Cloudflare refused it" }, "PUT"), input, undefined));

    await user.type(screen.getByLabelText("API token"), `${TOKEN}{Enter}`);

    expect(screen.getByText("Cloudflare refused it")).toBeInTheDocument();
    expect(screen.getByLabelText("API token")).toBeInvalid();
    expect(onClose).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("API token"), "x");

    expect(screen.queryByText("Cloudflare refused it")).not.toBeInTheDocument();
  });

  it("says to try again when the api gives no reason", async () => {
    const { user, connect } = setup({});
    connect.mockImplementation((input, options) => options?.onError?.(new Error("network"), input, undefined));

    await user.type(screen.getByLabelText("API token"), `${TOKEN}{Enter}`);

    expect(screen.getByText("Couldn't connect Cloudflare. Try again in a moment.")).toBeInTheDocument();
  });

  it("can't connect without a token", () => {
    setup({});

    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
  });

  it("locks the form while it connects", () => {
    setup({ isPending: true });

    expect(screen.getByLabelText("API token")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("closes on Cancel", async () => {
    const { user, onClose } = setup({});

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onClose).toHaveBeenCalled();
  });

  function setup(input: { isPending?: boolean }) {
    const connect = vi.fn<ReturnType<typeof DEPENDENCIES.useConnectCloudflareMutation>["mutate"]>();
    const enqueueSnackbar = vi.fn();
    const onClose = vi.fn();
    const dependencies: typeof DEPENDENCIES = {
      useConnectCloudflareMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useConnectCloudflareMutation>>({ mutate: connect, isPending: input.isPending ?? false }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    };
    render(<CloudflareTokenForm onClose={onClose} dependencies={dependencies} />);

    return { user: userEvent.setup(), connect, enqueueSnackbar, onClose };
  }
});
