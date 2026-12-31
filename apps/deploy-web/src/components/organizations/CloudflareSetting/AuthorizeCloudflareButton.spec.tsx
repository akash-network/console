import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { DEPENDENCIES } from "./AuthorizeCloudflareButton";
import { AuthorizeCloudflareButton } from "./AuthorizeCloudflareButton";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const AUTHORIZE_URL = "https://dash.cloudflare.com/oauth2/auth?state=sealed";

describe(AuthorizeCloudflareButton.name, () => {
  it("leaves for the page on Cloudflare the api names", async () => {
    const { user, startAuthorization, redirectTo } = setup({});
    startAuthorization.mockImplementation((input, options) => options?.onSuccess?.({ data: { url: AUTHORIZE_URL } }, input, undefined));

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(redirectTo).toHaveBeenCalledWith(AUTHORIZE_URL);
  });

  it.each([
    { error: new ApiError(503, { message: "Connect with an API token instead." }, "POST → 503"), says: "Connect with an API token instead." },
    { error: new Error("Network Error"), says: "Try again in a moment." }
  ])("stays and says $says when it can't be opened", async ({ error, says }) => {
    const { user, startAuthorization, redirectTo, enqueueSnackbar } = setup({});
    startAuthorization.mockImplementation((input, options) => options?.onError?.(error, input, undefined));

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(enqueueSnackbar.mock.lastCall?.[0].props).toMatchObject({ title: "Couldn't open Cloudflare", subTitle: says });
    expect(redirectTo).not.toHaveBeenCalled();
  });

  it("can't be pressed twice", () => {
    setup({ isPending: true });

    expect(screen.getByRole("button")).toBeDisabled();
  });

  function setup(input: { isPending?: boolean }) {
    const startAuthorization = vi.fn<ReturnType<typeof DEPENDENCIES.useStartCloudflareAuthorizationMutation>["mutate"]>();
    const enqueueSnackbar = vi.fn();
    const redirectTo = vi.fn();
    const dependencies: typeof DEPENDENCIES = {
      useStartCloudflareAuthorizationMutation: () =>
        mock<ReturnType<typeof DEPENDENCIES.useStartCloudflareAuthorizationMutation>>({ mutate: startAuthorization, isPending: input.isPending ?? false }),
      useSnackbar: () => mock<ReturnType<typeof DEPENDENCIES.useSnackbar>>({ enqueueSnackbar })
    };
    render(
      <AuthorizeCloudflareButton redirectTo={redirectTo} dependencies={dependencies}>
        Connect
      </AuthorizeCloudflareButton>
    );

    return { user: userEvent.setup(), startAuthorization, enqueueSnackbar, redirectTo };
  }
});
