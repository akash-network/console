import type { APIRequestContext, APIResponse, BrowserContext, Page } from "@playwright/test";
import { describe, expect, it } from "vitest";
import { mock } from "vitest-mock-extended";

import { switchToPersonalAccount } from "./personal-account";

const BASE_URL = "https://console.test";

type ListedOrganization = { id: string; type: "personal" | "team"; isActive: boolean };

describe(switchToPersonalAccount.name, () => {
  it("switches to the personal account and reloads when the sign-in opened a team", async () => {
    const { page, request, context } = setup({
      organizations: [
        { id: "team-a", type: "team", isActive: true },
        { id: "personal-1", type: "personal", isActive: false }
      ]
    });

    await switchToPersonalAccount(page, BASE_URL);

    expect(request.get).toHaveBeenCalledWith(`${BASE_URL}/api/proxy/v1/organizations`);
    expect(context.addCookies).toHaveBeenCalledWith([{ name: "__Host-console_org", value: "personal-1", url: BASE_URL }]);
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(context.addCookies.mock.invocationCallOrder[0]).toBeLessThan(page.reload.mock.invocationCallOrder[0]);
  });

  it("leaves the page alone when the personal account is already open", async () => {
    const { page, context } = setup({
      organizations: [
        { id: "personal-1", type: "personal", isActive: true },
        { id: "team-a", type: "team", isActive: false }
      ]
    });

    await switchToPersonalAccount(page, BASE_URL);

    expect(context.addCookies).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("fails with the status when the organizations cannot be listed", async () => {
    const { page } = setup({ organizations: [], listStatus: 502 });

    await expect(switchToPersonalAccount(page, BASE_URL)).rejects.toThrow("HTTP 502");
  });

  it("fails when the account has no personal organization", async () => {
    const { page } = setup({ organizations: [{ id: "team-a", type: "team", isActive: true }] });

    await expect(switchToPersonalAccount(page, BASE_URL)).rejects.toThrow("no personal organization");
  });

  function setup(input: { organizations: ListedOrganization[]; listStatus?: number }) {
    const status = input.listStatus ?? 200;
    const response = mock<APIResponse>();
    response.ok.mockReturnValue(status < 400);
    response.status.mockReturnValue(status);
    response.json.mockResolvedValue({ data: input.organizations });

    const request = mock<APIRequestContext>();
    request.get.mockResolvedValue(response);
    const context = mock<BrowserContext>();
    const page = Object.assign(mock<Page>(), { request });
    page.context.mockReturnValue(context);

    return { page, request, context };
  }
});
