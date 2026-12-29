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

  it("asks before disconnecting", async () => {
    const { user, dependencies } = setup({ connection: {} });
    expect(dependencies.DisconnectCloudflareDialog).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(dependencies.DisconnectCloudflareDialog).toHaveBeenCalled();
  });

  function setup(input: { isFlagOn?: boolean; role?: OrganizationRole; connection?: Partial<CloudflareConnection> | null; isError?: boolean }) {
    const refetch = vi.fn();
    const connection = input.connection && { domains: ["example.com"], connectedAt: "2027-01-01T00:00:00.000Z", tokenExpiresAt: null, ...input.connection };
    const useCloudflareConnectionQuery = vi.fn<typeof DEPENDENCIES.useCloudflareConnectionQuery>(() =>
      Object.assign(mock<ReturnType<typeof DEPENDENCIES.useCloudflareConnectionQuery>>(), { data: connection, isError: input.isError ?? false, refetch })
    );
    const dependencies = MockComponents(DEPENDENCIES, {
      useFlag: flag => flag === "deployment_failover" && (input.isFlagOn ?? true),
      useCloudflareConnectionQuery
    });
    const { container } = render(<CloudflareSection organization={{ role: input.role ?? "owner" }} dependencies={dependencies} />);

    return { user: userEvent.setup(), container, dependencies, refetch, useCloudflareConnectionQuery };
  }
});
