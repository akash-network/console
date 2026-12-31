import { describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";

import type { OrganizationOutput, OrganizationType } from "@src/types/organization";
import type { CustomUserProfile } from "@src/types/user";
import { DEPENDENCIES, ProfilePage } from "./ProfilePage";

import { render, screen } from "@testing-library/react";
import { buildUser } from "@tests/seeders/user";
import { MockComponents } from "@tests/unit/mocks";

describe(ProfilePage.name, () => {
  it("shows the sign-in email under Account", () => {
    setup({ user: { email: "alice@example.com" } });

    expect(screen.getByRole("heading", { name: "Profile", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Account" })).toHaveTextContent("alice@example.com");
    expect(screen.getByRole("region", { name: "Email" })).toBeInTheDocument();
  });

  it("hands each setting the profile it edits", () => {
    const { user, UsernameSetting, ProductUpdatesSetting, TimezoneSetting, DeleteAccountSection, AssistantPrivacySection } = setup({
      user: { username: "alice", email: "alice@example.com", timezone: "Europe/Paris" }
    });

    expect(UsernameSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ username: "alice" }));
    expect(ProductUpdatesSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ user }));
    expect(TimezoneSetting.mock.lastCall?.[0]).toEqual(expect.objectContaining({ user }));
    expect(DeleteAccountSection.mock.lastCall?.[0]).toEqual(expect.objectContaining({ email: "alice@example.com" }));
    expect(AssistantPrivacySection).toHaveBeenCalled();
  });

  it("titles the page Profile and shows the layout loader while the profile loads", () => {
    const { Layout, NextSeo } = setup({ user: {}, isLoading: true });

    expect(NextSeo.mock.lastCall?.[0]).toEqual(expect.objectContaining({ title: "Profile" }));
    expect(Layout.mock.lastCall?.[0]).toEqual(expect.objectContaining({ isLoading: true, disableContainer: true }));
  });

  it("keeps the Cloudflare connection of a personal account here", () => {
    const { CloudflareSection } = setup({ user: {}, organizationType: "personal" });

    expect(CloudflareSection.mock.lastCall?.[0]).toEqual(expect.objectContaining({ organization: expect.objectContaining({ role: "owner" }) }));
  });

  it.each(["team", undefined] as const)("leaves the Cloudflare connection out when the active organization is %s", organizationType => {
    const { CloudflareSection } = setup({ user: {}, organizationType });

    expect(CloudflareSection).not.toHaveBeenCalled();
  });

  function setup(input: { user: Partial<CustomUserProfile>; isLoading?: boolean; organizationType?: OrganizationType }) {
    const user = buildUser(input.user);
    const dependencies = MockComponents(DEPENDENCIES, {
      useCustomUser: () => mock<ReturnType<typeof DEPENDENCIES.useCustomUser>>({ isLoading: input.isLoading ?? false }),
      useActiveOrganization: () =>
        mock<ReturnType<typeof DEPENDENCIES.useActiveOrganization>>({
          activeOrganization: input.organizationType && mock<OrganizationOutput>({ type: input.organizationType, role: "owner" })
        })
    });

    render(<ProfilePage user={user} dependencies={dependencies} />);

    return {
      user,
      Layout: vi.mocked(dependencies.Layout),
      NextSeo: vi.mocked(dependencies.NextSeo),
      UsernameSetting: vi.mocked(dependencies.UsernameSetting),
      ProductUpdatesSetting: vi.mocked(dependencies.ProductUpdatesSetting),
      TimezoneSetting: vi.mocked(dependencies.TimezoneSetting),
      DeleteAccountSection: vi.mocked(dependencies.DeleteAccountSection),
      CloudflareSection: vi.mocked(dependencies.CloudflareSection),
      AssistantPrivacySection: vi.mocked(dependencies.AssistantPrivacySection)
    };
  }
});
