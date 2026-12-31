import type { Page } from "@playwright/test";

import { activeOrganizationCookieName } from "./team-janitor";

type OrganizationListBody = { data: { id: string; type: string; isActive: boolean }[] };

/** A sign-in opens the organization the account used last, and the sandbox provider bids for the test account's personal wallet only. */
export async function switchToPersonalAccount(page: Page, baseUrl: string): Promise<void> {
  const response = await page.request.get(`${baseUrl}/api/proxy/v1/organizations`);
  if (!response.ok()) throw new Error(`listing the test account's organizations answered HTTP ${response.status()}`);

  const { data: organizations } = (await response.json()) as OrganizationListBody;
  const personal = organizations.find(organization => organization.type === "personal");
  if (!personal) throw new Error("the test account has no personal organization");
  if (personal.isActive) return;

  await page.context().addCookies([{ name: activeOrganizationCookieName(baseUrl), value: personal.id, url: baseUrl }]);
  await page.reload();
}
