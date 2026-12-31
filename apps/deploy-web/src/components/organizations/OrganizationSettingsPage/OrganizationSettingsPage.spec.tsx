import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OrganizationOutput, OrganizationRole, OrganizationType } from "@src/types/organization";
import { DEPENDENCIES, OrganizationSettingsPage } from "./OrganizationSettingsPage";

import { render, screen } from "@testing-library/react";
import { MockComponents } from "@tests/unit/mocks";

describe(OrganizationSettingsPage.name, () => {
  it("lets the owner rename the organization and transfer its ownership", () => {
    const { OrganizationNameSetting, OwnershipTransferSetting, SettingsLayout, AdminAccessRequestNotice } = setup({ role: "owner" });

    expect(SettingsLayout.mock.lastCall?.[0]).toEqual(expect.objectContaining({ title: "General" }));
    expect(OrganizationNameSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ organization: expect.objectContaining({ id: "org-2" }) }));
    expect(OwnershipTransferSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ organization: expect.objectContaining({ name: "Acme Corp" }) }));
    expect(screen.getByRole("heading", { name: "Ownership" })).toBeInTheDocument();
    expect(AdminAccessRequestNotice).not.toHaveBeenCalled();
  });

  it.each(["owner", "admin", "member", "viewer", "billing"] as const)("offers a %s to leave the organization in the danger zone", role => {
    const { LeaveOrganizationSetting } = setup({ role });

    expect(screen.getByRole("heading", { name: "Danger zone" })).toBeInTheDocument();
    expect(LeaveOrganizationSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ organization: expect.objectContaining({ id: "org-2", role }) }));
  });

  it.each(["owner", "admin", "member", "viewer", "billing"] as const)("shows a %s the delete row in the danger zone too", role => {
    const { LeaveOrganizationSetting, DeleteTeamSetting } = setup({ role });

    expect(screen.getByRole("heading", { name: "Danger zone" })).toBeInTheDocument();
    expect(LeaveOrganizationSetting).toHaveBeenCalled();
    expect(DeleteTeamSetting.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ organization: expect.objectContaining({ id: "org-2", name: "Acme Corp", role }) })
    );
  });

  it("hands the organization to the Cloudflare section, which knows who may see it", () => {
    const { CloudflareSection } = setup({ role: "admin" });

    expect(CloudflareSection.mock.lastCall?.[0]).toEqual(expect.objectContaining({ organization: expect.objectContaining({ id: "org-2", role: "admin" }) }));
  });

  it("lets an admin rename the organization but not transfer it", () => {
    const { OrganizationNameSetting, OwnershipTransferSetting, AdminAccessRequestNotice } = setup({ role: "admin" });

    expect(OrganizationNameSetting).toHaveBeenCalled();
    expect(OwnershipTransferSetting).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Ownership" })).not.toBeInTheDocument();
    expect(AdminAccessRequestNotice).not.toHaveBeenCalled();
  });

  it.each(["member", "viewer", "billing"] as const)("shows a %s the name as plain text with a way to ask for admin access", role => {
    const { OrganizationNameSetting, OwnershipTransferSetting, AdminAccessRequestNotice } = setup({ role });

    expect(OrganizationNameSetting).not.toHaveBeenCalled();
    expect(OwnershipTransferSetting).not.toHaveBeenCalled();
    expect(screen.getByText("Acme Corp", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("Shown to members across Console and in invitations.")).toBeInTheDocument();
    expect(AdminAccessRequestNotice.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({ organization: expect.objectContaining({ id: "org-2", role }), adminOnlyAction: "rename it" })
    );
  });

  it("sends a personal account away, since it has no general settings", () => {
    const { replace, OrganizationNameSetting } = setup({ type: "personal" });

    expect(replace).toHaveBeenCalledWith("/deployments");
    expect(OrganizationNameSetting).not.toHaveBeenCalled();
  });

  it("sends the user away when no organization could be loaded", () => {
    const { replace } = setup({ hasOrganization: false, hasNoOrganizations: true });

    expect(replace).toHaveBeenCalledWith("/deployments");
  });

  it("waits for the active organization without leaving", () => {
    const { replace, OrganizationNameSetting, Layout } = setup({ hasOrganization: false });

    expect(replace).not.toHaveBeenCalled();
    expect(OrganizationNameSetting).not.toHaveBeenCalled();
    expect(Layout.mock.lastCall?.[0]).toEqual(expect.objectContaining({ isLoading: true }));
  });

  function setup(input: { role?: OrganizationRole; type?: OrganizationType; hasOrganization?: boolean; hasNoOrganizations?: boolean }) {
    const organization: OrganizationOutput = {
      id: "org-2",
      name: "Acme Corp",
      slug: "acme-corp",
      type: input.type ?? "team",
      role: input.role ?? "owner",
      isActive: true,
      hasPaymentMethod: true,
      createdAt: "2026-02-01T00:00:00Z"
    };
    const replace = vi.fn();
    const Layout = vi.fn<typeof DEPENDENCIES.Layout>(({ children }) => <>{children}</>);
    const SettingsLayout = vi.fn<typeof DEPENDENCIES.SettingsLayout>(({ children }) => <>{children}</>);
    const OrganizationNameSetting = vi.fn<typeof DEPENDENCIES.OrganizationNameSetting>(() => null);
    const OwnershipTransferSetting = vi.fn<typeof DEPENDENCIES.OwnershipTransferSetting>(() => null);
    const AdminAccessRequestNotice = vi.fn<typeof DEPENDENCIES.AdminAccessRequestNotice>(() => null);
    const LeaveOrganizationSetting = vi.fn<typeof DEPENDENCIES.LeaveOrganizationSetting>(() => null);
    const CloudflareSection = vi.fn<typeof DEPENDENCIES.CloudflareSection>(() => null);
    const DeleteTeamSetting = vi.fn<typeof DEPENDENCIES.DeleteTeamSetting>(() => null);

    const dependencies = MockComponents(DEPENDENCIES, {
      Layout,
      SettingsLayout,
      OrganizationNameSetting,
      OwnershipTransferSetting,
      AdminAccessRequestNotice,
      LeaveOrganizationSetting,
      DeleteTeamSetting,
      CloudflareSection,
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          activeOrganization: input.hasOrganization ?? true ? organization : undefined,
          isError: input.hasNoOrganizations ?? false
        }),
      useRouter: () => mock<ReturnType<typeof DEPENDENCIES.useRouter>>({ replace })
    });

    render(<OrganizationSettingsPage dependencies={dependencies} />);

    return {
      CloudflareSection,
      replace,
      Layout,
      SettingsLayout,
      OrganizationNameSetting,
      OwnershipTransferSetting,
      AdminAccessRequestNotice,
      LeaveOrganizationSetting,
      DeleteTeamSetting
    };
  }
});
