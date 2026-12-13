import type { Page } from "@playwright/test";

import { testEnvConfig } from "../fixture/test-env.config";

export class OnboardingPickerPage {
  constructor(readonly page: Page) {}

  async goto() {
    await this.page.goto(`${testEnvConfig.BASE_URL}/onboarding`);
  }

  getHeading() {
    return this.page.getByRole("heading", { name: /what do you want to do first/i });
  }

  async deploy(template: "Hello world" | "Space Agent") {
    await this.openDeployAppPath();
    const heading = this.page.getByRole("heading", { name: template, exact: true });
    const card = this.page
      .locator("div")
      .filter({ has: heading })
      .filter({ has: this.page.getByRole("button", { name: /deploy now/i }) })
      .last();

    await card.getByRole("button", { name: /deploy now/i }).click();
  }

  async skipOnboarding() {
    await this.page.getByRole("button", { name: /^skip for now$/i }).click();
  }

  /** Follows the "Deploy image" path — bringing your own Docker image — into the configure screen. */
  async deployImage() {
    await this.openDeployAppPath();
    await this.page.getByRole("link", { name: /deploy image/i }).click();
  }

  private async openDeployAppPath() {
    await this.getHeading().waitFor({ timeout: 60_000 });
    const deployAppChoice = this.page.getByRole("button", { name: /^deploy an app/i });
    if (await deployAppChoice.isVisible()) await deployAppChoice.click();
    await this.page.getByRole("tab", { name: /deploy an app/i, selected: true }).waitFor({ timeout: 30_000 });
  }
}
