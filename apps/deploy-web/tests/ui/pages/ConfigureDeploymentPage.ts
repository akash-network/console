import type { Download, Page } from "@playwright/test";

import { testEnvConfig } from "../fixture/test-env.config";
import { AppNav } from "./AppNav";

type FeedActivity = { type: string; status: string; meta: { dseq?: string; error?: { message?: string } } };
type ActivityFeedBody = { data?: { activities?: FeedActivity[] } };

export type DeployLanding = "deployment" | "deploymentsList";

/**
 * Drives the "Configure your deployment" screen and its quoting lifecycle: configure a spec, request
 * quotes (creates the deployment), then cancel-and-edit (closes it). Interactions only, assertions live
 * in the spec. Every locator but `sshKeyStep` matches both the three pane layout and the two panel one, since
 * the layout follows a feature flag that can change without a deploy.
 */
export class ConfigureDeploymentPage {
  constructor(readonly page: Page) {}

  async goto() {
    await this.page.goto(`${testEnvConfig.BASE_URL}/new-deployment/configure`);
    await this.waitForConfigureScreen(15_000);
  }

  /**
   * Reaches the configure screen the way a user does: from the app home, opening the Deploy entry in whichever
   * nav is rendered (the new deployment picker), then choosing "Bring your own container", which routes on to
   * configure, rather than deep-linking to the URL.
   */
  async open() {
    await this.openFromPicker("Bring your own container");
  }

  /** The Container-VM entry: the same picker walk through the card that seeds an SSH-accessible linux VM. */
  async openContainerVm() {
    await this.openFromPicker("Spin up a Linux machine");
  }

  /** The legacy Container-VM URL, kept alive for old links and bookmarks; it redirects onto configure. */
  async gotoDeployLinux() {
    await this.page.goto(`${testEnvConfig.BASE_URL}/deploy-linux`);
    await this.waitForConfigureScreen(30_000);
  }

  /**
   * Answers deployment creation locally and records every attempt, so a submit can be driven against a deployed
   * environment with no chance of putting a deployment on chain even if the form's own guards regress.
   */
  async blockDeploymentCreation(): Promise<string[]> {
    const attempts: string[] = [];

    await this.page.route(/\/api\/proxy\/v1\/deployments(\?|$)/, async route => {
      if (route.request().method() !== "POST") {
        return route.fallback();
      }

      attempts.push(route.request().postData() ?? "");
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "blocked by e2e" }) });
    });

    return attempts;
  }

  /** Continues from a picker reached some other way, such as a project's own "New deployment" link, which keeps that project. */
  async continueWithOwnContainer() {
    await this.pickStartingPoint("Bring your own container");
  }

  private async openFromPicker(cardTitle: string) {
    await this.page.goto(`${testEnvConfig.BASE_URL}/`, { waitUntil: "commit" });
    await new AppNav(this.page).openDeploy();
    await this.pickStartingPoint(cardTitle);
  }

  private async pickStartingPoint(cardTitle: string) {
    await this.page.getByRole("button", { name: cardTitle }).click({ timeout: 60_000 });
    await this.waitForConfigureScreen(30_000);
  }

  /** A Container-VM setup lands on its SSH key step, a modal that hides the heading behind it from the accessibility tree. */
  private async waitForConfigureScreen(timeout: number) {
    await this.page.getByRole("heading", { name: "Configure your deployment" }).or(this.sshKeyStep()).first().waitFor({ state: "visible", timeout });
  }

  async reload() {
    await this.page.reload();
    await this.waitForConfigureScreen(15_000);
  }

  async fillImageName(image: string) {
    await this.dockerImageInput().fill(image);
  }

  async fillDeploymentName(name: string) {
    await this.page.getByRole("textbox", { name: "Deployment name" }).fill(name);
  }

  /** The "Deploying to {organization} / {project}" line above the configuration. */
  deployTarget() {
    return this.page.getByText("Deploying to").locator("..");
  }

  async selectDistro(distro: string) {
    await this.distributionSelect().click();
    await this.page.getByRole("option", { name: distro }).click();
  }

  /** Arms the download listener before the click, since the zip is saved synchronously once the key pair exists. */
  async generateSshKeys(): Promise<Download> {
    const download = this.page.waitForEvent("download", { timeout: 30_000 });
    await this.page.getByRole("button", { name: "Generate new key" }).click();
    return download;
  }

  /** The account's answer to the first draft save carrying `sdlFragment`; arm it before the edit, since the save goes out once typing settles. */
  waitForDraftSave(sdlFragment: string) {
    return this.page.waitForResponse(
      response =>
        response.request().method() === "PUT" &&
        /\/api\/proxy\/v1\/configure-drafts\/[^/?]+$/.test(response.url()) &&
        (response.request().postData() ?? "").includes(sdlFragment),
      { timeout: 30_000 }
    );
  }

  async requestQuotes() {
    await this.requestQuotesButton().click();
  }

  /** Forced because Playwright waits for an `aria-disabled` button to become enabled, while a held press must still reach the app. */
  async pressHeldRequestQuotes() {
    await this.requestQuotesButton().click({ force: true });
  }

  async cancelAndEdit() {
    await this.page
      .getByRole("button", { name: "Cancel and edit" })
      .or(this.page.getByRole("button", { name: "Edit", exact: true }))
      .first()
      .click();
  }

  dockerImageInput() {
    return this.page.getByRole("textbox", { name: "Docker image" });
  }

  /** The image card, which is titled "Operating System" instead of "Docker" for a Container-VM service. */
  operatingSystemCard() {
    return this.page.getByRole("button", { name: /(Collapse|Expand) Operating System/ });
  }

  distributionSelect() {
    return this.page.getByRole("combobox", { name: "Distribution" });
  }

  sshPublicKeyInput() {
    return this.page.getByRole("textbox", { name: "SSH public key" });
  }

  /** Asks a Container-VM setup for its key up front, and again when a provider is chosen without one. */
  sshKeyStep() {
    return this.page.getByRole("dialog", { name: "Add an SSH key" });
  }

  async skipSshKeyStep() {
    await this.sshKeyStep().getByRole("button", { name: "Not now" }).click();
  }

  sshKeyRequiredReason() {
    return this.page.getByText("Your VM needs an SSH key before you can choose a provider.", { exact: true }).filter({ visible: true });
  }

  async addSshKeyFromBlockedNotice() {
    await this.page.getByRole("button", { name: "Add SSH key" }).click();
  }

  /** Exact so it skips the blocked-submit snackbar, which repeats the message prefixed with the service name. */
  sshKeyRequiredError() {
    return this.page.getByText("SSH Public key is required.", { exact: true });
  }

  cpuInput() {
    return this.page.getByRole("spinbutton", { name: "vCPU" });
  }

  /** Disabled in the three pane layout and not rendered in the two panel one, so none exists while the spec is locked. */
  editableCpuInput() {
    return this.cpuInput().and(this.page.locator(":enabled"));
  }

  requestQuotesButton() {
    return this.page.getByRole("button", { name: "Request quotes" }).or(this.page.getByRole("button", { name: "Choose a provider" }));
  }

  /** The lock banner copy of the three pane layout, or the hint under the locked rail's Edit button. */
  lockBannerText() {
    return this.page.getByText("Changing a locked setting needs new quotes.").or(this.page.getByText("unlocks · bids reset"));
  }

  marketplaceHeading() {
    return this.page.getByRole("heading", { name: /Compute Marketplace/i });
  }

  /** The marketplace pane region — used to scope provider rows away from the deployment pane's "Select service-N" buttons. */
  marketplace() {
    return this.page.getByRole("region", { name: /Compute Marketplace/i });
  }

  /**
   * Waits for the first submitted bid's Select button in the marketplace, then presses it from the keyboard. The two
   * panel layout keeps that button for keyboard and assistive technology but hides it, so a pointer click on it
   * could land on another row.
   */
  async selectFirstAvailableProvider() {
    const select = this.marketplace()
      .getByRole("button", { name: /^Select / })
      .first();
    await select.press("Enter", { timeout: 90_000 });
  }

  reviewDialog() {
    return this.page.getByRole("dialog");
  }

  async confirmAndDeploy() {
    await this.reviewDialog()
      .getByRole("button", { name: /confirm and deploy/i })
      .click();
  }

  /** Confirms the deploy and ends up on the deployment's page, as {@link openDeploymentOnceDeployed} does. */
  async confirmAndOpenDeployment(dseq: string): Promise<DeployLanding> {
    await this.confirmAndDeploy();
    return this.openDeploymentOnceDeployed(dseq);
  }

  /**
   * Ends up on the deployment's page once a deploy that is underway finishes. The page goes there on its own when the lease
   * is created during the request; when the lease finishes in the background it leaves the user on the deployments list,
   * so this waits for the activity feed to report the deploy done before opening the deployment, and throws its reason if
   * it failed. Resolves to where the deploy first landed the user.
   */
  async openDeploymentOnceDeployed(dseq: string, { timeout = 180_000 }: { timeout?: number } = {}): Promise<DeployLanding> {
    const deploymentPath = `/deployments/${dseq}`;
    await this.page.waitForURL(url => url.pathname === deploymentPath || url.pathname === "/deployments", { timeout });
    if (new URL(this.page.url()).pathname === deploymentPath) return "deployment";

    const finishedDeploy = await this.waitForDeployToFinish(dseq);
    if (finishedDeploy?.status !== "succeeded") {
      throw new Error(`The deploy of ${dseq} ${finishedDeploy?.status}: ${finishedDeploy?.meta.error?.message ?? "no reason given"}`);
    }

    await this.page.goto(`${testEnvConfig.BASE_URL}${deploymentPath}`);
    return "deploymentsList";
  }

  /** The list keeps polling the feed, which lists a finished deploy on every later answer, so a deploy that finished before the wait began is still seen. */
  private async waitForDeployToFinish(dseq: string) {
    let finishedDeploy: FeedActivity | undefined;
    await this.page.waitForResponse(
      async response => {
        if (!/\/api\/proxy\/v1\/activities(\?|$)/.test(response.url())) return false;
        const body: ActivityFeedBody | null = await response.json().catch(() => null);
        const deploy = body?.data?.activities?.find(
          activity => activity.type === "lease_create" && activity.meta.dseq === dseq && activity.status !== "pending"
        );
        if (deploy) finishedDeploy = deploy;
        return !!deploy;
      },
      { timeout: 180_000 }
    );

    return finishedDeploy;
  }
}
