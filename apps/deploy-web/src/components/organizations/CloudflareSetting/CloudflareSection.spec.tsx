import { addDays, subDays } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { CloudflareConnection } from "@src/types/cloudflare-connection";
import type { OrganizationRole } from "@src/types/organization";
import { CloudflareSection, DEPENDENCIES } from "./CloudflareSection";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MockComponents } from "@tests/unit/mocks";

describe(CloudflareSection.name, () => {
  it.each([
    { because: "the flag is off", input: { isFlagOn: false } },
    { because: "the member is not an owner or admin", input: { role: "member" as const } },
    { because: "the member only handles billing", input: { role: "billing" as const } }
  ])("shows nothing and asks for nothing when $because", ({ input }) => {
    const { container, useCloudflareConnectionQuery } = setup(input);

    expect(container).toBeEmptyDOMElement();
    expect(useCloudflareConnectionQuery).toHaveBeenCalledWith({ enabled: false });
  });

  it.each(["owner", "admin"] as const)("lets an %s connect Cloudflare", async role => {
    const { user, dependencies } = setup({ role, connection: null });

    await user.click(screen.getByRole("button", { name: "Connect" }));

    expect(dependencies.CloudflareTokenForm).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect" })).not.toBeInTheDocument();
  });

  it("connects by authorizing where it can, with an API token as the second option", async () => {
    const { user, dependencies } = setup({ connection: null, canAuthorize: true });
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
    expect(dependencies.CloudflareTokenForm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Use an API token" }));

    expect(dependencies.CloudflareTokenForm).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect" })).not.toBeInTheDocument();
  });

  it("offers only the API token where Console can't be authorized", () => {
    const { dependencies } = setup({ connection: null });

    expect(dependencies.AuthorizeCloudflareButton).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Use an API token" })).not.toBeInTheDocument();
  });

  it.each([true, false])("offers to connect again after Cloudflare withdrew the access only where it can: %s", canAuthorize => {
    setup({ connection: { method: "authorization", needsReconnecting: true }, canAuthorize });

    expect(screen.queryAllByRole("button", { name: "Connect again" })).toHaveLength(canAuthorize ? 1 : 0);
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("doesn't offer to connect again while the access works", () => {
    const { dependencies } = setup({ connection: { method: "authorization" }, canAuthorize: true });

    expect(dependencies.AuthorizeCloudflareButton).not.toHaveBeenCalled();
  });

  it("offers nothing to press while the connection loads", () => {
    setup({});

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers another try when the connection can't be loaded", async () => {
    const { user, refetch } = setup({ isError: true });

    expect(screen.getByText("Couldn't load the connection.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(refetch).toHaveBeenCalled();
  });

  it("still offers to connect when a refresh fails after it knew nothing is connected", () => {
    setup({ connection: null, isError: true });

    expect(screen.queryByText("Couldn't load the connection.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("offers to connect after disconnecting while the domains were being changed", async () => {
    const { user, showConnection } = setup({ connection: { method: "authorization" } });
    await user.click(screen.getByRole("button", { name: "Change domains" }));

    showConnection(null);

    expect(screen.getByRole("button", { name: "Connect" })).toBeInTheDocument();
  });

  it("doesn't ask to disconnect a new connection because the last one was being disconnected", async () => {
    const { user, dependencies, showConnection } = setup({ connection: {} });
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(dependencies.DisconnectCloudflareDialog).toHaveBeenCalled();

    showConnection(null);
    vi.mocked(dependencies.DisconnectCloudflareDialog).mockClear();
    showConnection({});

    expect(dependencies.DisconnectCloudflareDialog).not.toHaveBeenCalled();
  });

  it("doesn't bring back the domains form that was open before Cloudflare withdrew the access", async () => {
    const { user, showConnection } = setup({ connection: { method: "authorization" } });
    await user.click(screen.getByRole("button", { name: "Change domains" }));

    showConnection({ method: "authorization", needsReconnecting: true });
    showConnection({ method: "authorization" });

    expect(screen.getByRole("button", { name: "Change domains" })).toBeInTheDocument();
  });

  it("offers an API token instead of a withdrawn authorization where Console can't be authorized", async () => {
    const { user, dependencies } = setup({ connection: { method: "authorization", needsReconnecting: true } });

    await user.click(screen.getByRole("button", { name: "Use an API token" }));

    expect(dependencies.CloudflareTokenForm).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Use an API token" })).not.toBeInTheDocument();
  });

  it.each([{ domains: [] }, { domains: ["example.com"] }])(
    "replaces the domains form with the token form when it asks for a token: %o",
    async ({ domains }) => {
      const { user, dependencies, showConnection } = setup({ connection: { method: "authorization", domains: ["example.com"] } });
      await user.click(screen.getByRole("button", { name: "Change domains" }));
      showConnection({ method: "authorization", domains });
      const form = vi.mocked(dependencies.CloudflareDomainsForm);
      expect(form.mock.lastCall?.[0].canAuthorize).toBe(false);
      expect(dependencies.CloudflareTokenForm).not.toHaveBeenCalled();

      act(() => form.mock.lastCall?.[0].onUseToken());
      form.mockClear();
      showConnection({ method: "authorization", domains });

      expect(dependencies.CloudflareTokenForm).toHaveBeenCalled();
      expect(form).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Change domains" })).not.toBeInTheDocument();
    }
  );

  it("lists the domains Console can update", () => {
    setup({ connection: { domains: ["example.com", "example.org"] } });

    expect(screen.getByText("Console can update example.com, example.org.")).toBeInTheDocument();
    expect(screen.queryByText(/expire/)).not.toBeInTheDocument();
  });

  it("says when the token expires", () => {
    setup({ connection: { tokenExpiresAt: addDays(new Date(), 30).toISOString() } });

    expect(screen.getByText(/^The token expires on/)).toBeInTheDocument();
  });

  it("asks to replace a token that has expired", () => {
    setup({ connection: { tokenExpiresAt: subDays(new Date(), 1).toISOString() } });

    expect(screen.getByText(/^The token expired on .* Replace it\.$/)).toBeInTheDocument();
  });

  it("opens the token form to replace the token and closes it again", async () => {
    const { user, dependencies } = setup({ connection: {} });

    await user.click(screen.getByRole("button", { name: "Replace token" }));
    expect(screen.queryByRole("button", { name: "Replace token" })).not.toBeInTheDocument();
    act(() => vi.mocked(dependencies.CloudflareTokenForm).mock.lastCall?.[0].onClose());

    expect(screen.getByRole("button", { name: "Replace token" })).toBeInTheDocument();
  });

  it("asks which domains to update right after authorizing, with no way to skip it", () => {
    const { dependencies } = setup({ connection: { method: "authorization", domains: [] } });

    expect(screen.getByText("Choose the domains Console can update.")).toBeInTheDocument();
    expect(dependencies.CloudflareDomainsForm).toHaveBeenCalledWith(expect.objectContaining({ chosenDomains: [], onClose: undefined }), expect.anything());
    expect(screen.queryByRole("button", { name: "Change domains" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
  });

  it("lets the domains of an authorization be changed", async () => {
    const { user, dependencies } = setup({ connection: { method: "authorization", domains: ["example.com"] } });
    expect(screen.queryByRole("button", { name: "Replace token" })).not.toBeInTheDocument();
    expect(dependencies.CloudflareDomainsForm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Change domains" }));
    expect(screen.queryByRole("button", { name: "Change domains" })).not.toBeInTheDocument();
    expect(dependencies.CloudflareDomainsForm).toHaveBeenCalledWith(expect.objectContaining({ chosenDomains: ["example.com"] }), expect.anything());

    act(() => vi.mocked(dependencies.CloudflareDomainsForm).mock.lastCall?.[0].onClose?.());
    expect(screen.getByRole("button", { name: "Change domains" })).toBeInTheDocument();
  });

  it("says when Cloudflare withdrew the access, offering no domains to choose", () => {
    const { dependencies } = setup({ connection: { method: "authorization", domains: [], needsReconnecting: true } });

    expect(screen.getByText("Cloudflare no longer gives Console access. Connect it again.")).toBeInTheDocument();
    expect(dependencies.CloudflareDomainsForm).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Change domains" })).not.toBeInTheDocument();
  });

  it.each(["authorization", "api_token"] as const)("asks before disconnecting an %s", async method => {
    const { user, dependencies } = setup({ connection: { method } });
    expect(dependencies.DisconnectCloudflareDialog).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(dependencies.DisconnectCloudflareDialog).toHaveBeenCalledWith(expect.objectContaining({ method }), expect.anything());
  });

  function setup(input: {
    isFlagOn?: boolean;
    role?: OrganizationRole;
    connection?: Partial<CloudflareConnection> | null;
    canAuthorize?: boolean;
    isError?: boolean;
  }) {
    const refetch = vi.fn();
    const stateOf = (connection: Partial<CloudflareConnection> | null) => ({
      connection: connection && {
        method: "api_token" as const,
        domains: ["example.com"],
        needsReconnecting: false,
        connectedAt: "2027-01-01T00:00:00.000Z",
        tokenExpiresAt: null,
        ...connection
      },
      canAuthorize: input.canAuthorize ?? false
    });
    let data = input.connection === undefined ? undefined : stateOf(input.connection);
    const useCloudflareConnectionQuery = vi.fn<typeof DEPENDENCIES.useCloudflareConnectionQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCloudflareConnectionQuery>>(), { data, isError: input.isError ?? false, refetch })
    );
    const dependencies = MockComponents(DEPENDENCIES, {
      useFlag: flag => flag === "deployment_failover" && (input.isFlagOn ?? true),
      useCloudflareConnectionQuery,
      AuthorizeCloudflareButton: vi.fn(({ children }) => <button type="button">{children}</button>)
    });
    const section = () => <CloudflareSection organization={{ role: input.role ?? "owner" }} dependencies={dependencies} />;
    const { container, rerender } = render(section());
    const showConnection = (connection: Partial<CloudflareConnection> | null) => {
      data = stateOf(connection);
      rerender(section());
    };

    return { showConnection, user: userEvent.setup(), container, dependencies, refetch, useCloudflareConnectionQuery };
  }
});
