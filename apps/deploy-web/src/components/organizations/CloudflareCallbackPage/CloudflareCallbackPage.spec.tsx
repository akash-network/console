import { ApiError } from "@akashnetwork/openapi-sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import { forgetCloudflareReturn, keepCloudflareReturnOutOfAddress } from "@src/lib/cloudflare-return/cloudflareReturn";
import type { OrganizationOutput } from "@src/types/organization";
import { CloudflareCallbackPage, DEPENDENCIES } from "./CloudflareCallbackPage";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

const ORGANIZATION_ID = "0b0a3f5e-0f43-4d0e-9a53-6f3c6a0c4f11";
const CALLBACK = "/organization/cloudflare/callback";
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
    expect(replace).not.toHaveBeenCalledWith(settings);

    complete.mock.lastCall?.[1]?.onSuccess?.(mock(), mock(), undefined);
    expect(replace).toHaveBeenCalledWith(settings);
  });

  it("takes the code out of the address and the router without waiting for the organizations", () => {
    const { replace } = setup({ ...RETURNED, organization: null });

    expect(`${window.location.pathname}${window.location.search}`).toBe(CALLBACK);
    expect(replace).toHaveBeenCalledWith(CALLBACK, undefined, { shallow: true });
  });

  it("uses a code that was taken out of the address before the app started", () => {
    const { complete } = setup({ ...RETURNED, isTakenAtStart: true });

    expect(complete).toHaveBeenCalledWith({ data: RETURNED }, expect.anything());
  });

  it("goes to settings instead of sending the code again when it is mounted a second time", () => {
    const { complete, replace, mountAgain } = setup(RETURNED);
    replace.mockClear();

    mountAgain();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/organization");
  });

  it("goes to settings when it is opened with nothing from Cloudflare", () => {
    const { complete, replace } = setup({});

    expect(replace).toHaveBeenCalledWith("/organization");
    expect(complete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("waits until it knows which organization is shown", () => {
    const { complete, switchOrganization } = setup({ ...RETURNED, organization: null });

    expect(complete).not.toHaveBeenCalled();
    expect(switchOrganization).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("first goes back to the organization it was started in, then connects there", () => {
    const { complete, switchOrganization, mountAgain } = setup({ ...RETURNED, organization: { id: "another" } });

    expect(switchOrganization).toHaveBeenCalledWith(ORGANIZATION_ID, { destination: CALLBACK });
    expect(complete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    mountAgain({ id: ORGANIZATION_ID });
    expect(complete).toHaveBeenCalledWith({ data: RETURNED }, expect.anything());
  });

  it("goes back to the organization it was started in when access was declined there", () => {
    const { complete, switchOrganization, mountAgain } = setup({
      state: RETURNED.state,
      error: "access_denied",
      organization: { id: "another", type: "personal" }
    });
    expect(switchOrganization).toHaveBeenCalledWith(ORGANIZATION_ID, { destination: CALLBACK });

    mountAgain({ id: ORGANIZATION_ID, type: "team" });

    expect(screen.getByRole("alert")).toHaveTextContent("Console wasn't given access on Cloudflare, so nothing has changed.");
    expect(screen.getByRole("link", { name: "Back to settings" })).toHaveAttribute("href", "/organization");
    expect(complete).not.toHaveBeenCalled();
  });

  it("connects nothing for an organization the user isn't in", () => {
    const { complete } = setup({ ...RETURNED, organization: { id: "another" }, isMember: false });

    expect(screen.getByRole("alert")).toHaveTextContent("This was started in an organization you don't belong to.");
    expect(complete).not.toHaveBeenCalled();
  });

  it("leads back to settings when access was declined", () => {
    const { complete } = setup({ state: RETURNED.state, error: "access_denied", organization: { id: ORGANIZATION_ID, type: "team" } });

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
    { failure: new ApiError(400, { message: "Started too long ago." }, "PUT → 400"), says: "Started too long ago." },
    { failure: new Error("Network Error"), says: "Something went wrong. Start connecting again in a moment." }
  ])("says why it wasn't connected: $says", ({ failure, says }) => {
    setup({ ...RETURNED, failure });

    expect(screen.getByRole("alert")).toHaveTextContent(says);
  });

  it("doesn't wait forever when the organizations can't be loaded", () => {
    setup({ ...RETURNED, organization: null, hasNoOrganizations: true });

    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
  });

  function setup(input: {
    code?: string;
    state?: string;
    error?: string;
    isTakenAtStart?: boolean;
    organization?: Partial<OrganizationOutput> | null;
    hasNoOrganizations?: boolean;
    isMember?: boolean;
    failure?: Error;
  }) {
    const query = Object.fromEntries(Object.entries({ code: input.code, state: input.state, error: input.error }).filter(([, value]) => value)) as Record<
      string,
      string
    >;
    const search = new URLSearchParams(query).toString();
    forgetCloudflareReturn();
    window.history.replaceState(null, "", search ? `${CALLBACK}?${search}` : CALLBACK);
    if (input.isTakenAtStart) keepCloudflareReturnOutOfAddress();
    onTestFinished(() => {
      forgetCloudflareReturn();
      window.history.replaceState(null, "", "/");
    });

    const complete = vi.fn<ReturnType<typeof DEPENDENCIES.useCompleteCloudflareAuthorizationMutation>["mutate"]>();
    const replace = vi.fn();
    const switchOrganization = vi.fn(() => input.isMember ?? true);
    const router = Object.assign(mock<ReturnType<typeof DEPENDENCIES.useRouter>>(), { replace, pathname: CALLBACK, query });
    const organizationOf = (organization: Partial<OrganizationOutput> = {}) => mock<OrganizationOutput>({ id: ORGANIZATION_ID, type: "team", ...organization });
    let activeOrganization = input.organization === null ? undefined : organizationOf(input.organization);
    const dependencies = MockComponents(DEPENDENCIES, {
      Layout: ({ children }) => <>{children}</>,
      useRouter: () => router,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({ activeOrganization, isError: input.hasNoOrganizations ?? false, switchOrganization }),
      useCompleteCloudflareAuthorizationMutation: () =>
        Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCompleteCloudflareAuthorizationMutation>>(), { mutate: complete, error: input.failure ?? null })
    });
    const page = () => <CloudflareCallbackPage dependencies={dependencies} />;
    const view = render(page());
    const mountAgain = (organization?: Partial<OrganizationOutput>) => {
      if (organization) activeOrganization = organizationOf(organization);
      view.unmount();
      render(page());
    };

    return { complete, replace, switchOrganization, mountAgain, rerender: () => view.rerender(page()) };
  }
});
