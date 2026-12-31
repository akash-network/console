import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OrganizationOutput } from "@src/types/organization";
import { CloudflareCallbackPage, DEPENDENCIES } from "./CloudflareCallbackPage";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

const ORGANIZATION_ID = "0b0a3f5e-0f43-4d0e-9a53-6f3c6a0c4f11";
const RETURNED = { code: "one-time-code", state: `${ORGANIZATION_ID}.sealed.state.value` };

describe(CloudflareCallbackPage.name, () => {
  it.each([
    { type: "team" as const, settings: "/organization" },
    { type: "personal" as const, settings: "/user/settings" }
  ])("hands what Cloudflare sent to the api once and returns to the settings of a $type organization", ({ type, settings }) => {
    const { complete, replace, rerender } = setup({ ...RETURNED, organization: { id: ORGANIZATION_ID, type } });
    rerender();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith({ data: RETURNED }, { onSuccess: expect.any(Function) });
    expect(screen.getByText("Connecting Cloudflare…")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();

    complete.mock.lastCall?.[1]?.onSuccess?.(mock(), mock(), undefined);
    expect(replace).toHaveBeenCalledWith(settings);
  });

  it("takes the code out of the address before using it, so a reload can't send it again", () => {
    const { complete, addressWhenCompleting } = setup(RETURNED);

    expect(complete).toHaveBeenCalledTimes(1);
    expect(addressWhenCompleting()).toBe("/organization/cloudflare/callback");
  });

  it("keeps the code in the address while switching organizations", () => {
    setup({ ...RETURNED, organization: { id: "another" } });

    expect(window.location.search).toBe("?code=one-time-code");
  });

  it("waits until it knows which organization is shown", () => {
    const { complete, switchOrganization } = setup({ ...RETURNED, organization: null });

    expect(complete).not.toHaveBeenCalled();
    expect(switchOrganization).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("first goes back to the organization it was started in", () => {
    const { complete, switchOrganization } = setup({ ...RETURNED, organization: { id: "another" } });

    expect(switchOrganization).toHaveBeenCalledWith(ORGANIZATION_ID, { destination: "/organization/cloudflare/callback?code=one-time-code" });
    expect(complete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("connects nothing for an organization the user isn't in", () => {
    const { complete } = setup({ ...RETURNED, organization: { id: "another" }, isMember: false });

    expect(screen.getByRole("alert")).toHaveTextContent("This was started in an organization you don't belong to.");
    expect(complete).not.toHaveBeenCalled();
  });

  it("leads back to settings when access was declined", () => {
    const { complete } = setup({ state: RETURNED.state, isDeclined: true, organization: { id: ORGANIZATION_ID, type: "team" } });

    expect(screen.getByRole("heading", { name: "Cloudflare wasn't connected" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Console wasn't given access on Cloudflare, so nothing has changed.");
    expect(screen.getByRole("link", { name: "Back to settings" })).toHaveAttribute("href", "/organization");
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([{ code: RETURNED.code }, { state: RETURNED.state }])("asks to start again when Cloudflare sent only %o", returned => {
    const { complete } = setup(returned);

    expect(screen.getByRole("alert")).toHaveTextContent("Cloudflare didn't send what Console needs. Start connecting again.");
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([
    { error: new ApiError(400, { message: "Started too long ago." }, "PUT → 400"), says: "Started too long ago." },
    { error: new Error("Network Error"), says: "Something went wrong. Start connecting again in a moment." }
  ])("says why it wasn't connected: $says", ({ error, says }) => {
    setup({ ...RETURNED, error });

    expect(screen.getByRole("alert")).toHaveTextContent(says);
  });

  it("doesn't wait forever when the organizations can't be loaded", () => {
    setup({ ...RETURNED, organization: null, hasNoOrganizations: true });

    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
  });

  function setup(input: {
    code?: string;
    state?: string;
    isDeclined?: boolean;
    organization?: Partial<OrganizationOutput> | null;
    hasNoOrganizations?: boolean;
    isMember?: boolean;
    error?: Error;
  }) {
    window.history.replaceState(null, "", "/organization/cloudflare/callback?code=one-time-code");
    let address = "";
    const complete = vi.fn<ReturnType<typeof DEPENDENCIES.useCompleteCloudflareAuthorizationMutation>["mutate"]>(() => {
      address = `${window.location.pathname}${window.location.search}`;
    });
    const replace = vi.fn();
    const switchOrganization = vi.fn(() => input.isMember ?? true);
    const router = mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ replace, asPath: "/organization/cloudflare/callback?code=one-time-code" });
    const activeOrganization = input.organization === null ? undefined : mock<OrganizationOutput>({ id: ORGANIZATION_ID, type: "team", ...input.organization });
    const dependencies = MockComponents(DEPENDENCIES, {
      Layout: ({ children }) => <>{children}</>,
      useRouter: () => router,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization, isError: input.hasNoOrganizations ?? false, switchOrganization }),
      useCompleteCloudflareAuthorizationMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCompleteCloudflareAuthorizationMutation>>(), { mutate: complete, error: input.error ?? null })
    });
    const page = () => <CloudflareCallbackPage code={input.code} state={input.state} isDeclined={input.isDeclined} dependencies={dependencies} />;
    const view = render(page());

    return { complete, addressWhenCompleting: () => address, replace, switchOrganization, rerender: () => view.rerender(page()) };
  }
});
