import createError from "http-errors";

import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";
import type { AppOwner, AppRelease, AppRuntime, AppRuntimeStatus, BuildRun, BuildState } from "@src/git-deployment/services/app-runtime/app-runtime";

const FIRST_DSEQ = 1_000_000;

export const UNFUNDED_MESSAGE = "Not enough balance to cover the deployment deposit. Add credits or turn on auto recharge to continue.";

export function buildRefOf(buildId: string): string {
  return `build-${buildId}`;
}

/** Stands in for the Akash runtime: keeps what Console asked of it per App, and reports each App's status as the test sets it. */
export class FakeAppRuntime implements AppRuntime {
  readonly keepsFinishedBuildsAlive = true;
  readonly #runs = new Map<string, BuildRun>();
  readonly #releases = new Map<string, AppRelease[]>();
  readonly #statuses = new Map<string, AppRuntimeStatus>();
  readonly #stoppedBuildRefs = new Set<string>();
  readonly #endedBuildRefs = new Set<string>();
  readonly #removedAppIds = new Set<string>();
  readonly #unavailableAppIds = new Set<string>();
  readonly #unfundedUserIds = new Set<string>();
  #nextDseq = FIRST_DSEQ;

  async assertCanStartBuild(owner: AppOwner): Promise<void> {
    this.#refuseWhenUnfunded(owner);
  }

  async assertCanDeploy(app: AppOutput): Promise<void> {
    this.#refuseWhenUnfunded(app);
  }

  async startBuild(app: AppOutput, run: BuildRun): Promise<string> {
    this.#refuseWhenUnavailable(app);
    this.#runs.set(run.buildId, run);

    return buildRefOf(run.buildId);
  }

  async stopBuild(_app: AppOutput, buildRef: string): Promise<void> {
    this.#stoppedBuildRefs.add(buildRef);
  }

  async getBuildState(_app: AppOutput, buildRef: string): Promise<BuildState> {
    return this.#endedBuildRefs.has(buildRef) ? "gone" : "alive";
  }

  async deploy(app: AppOutput, release: AppRelease): Promise<string> {
    this.#refuseWhenUnavailable(app);
    this.#releases.set(app.id, [...this.releasesOf(app.id), release]);

    return app.productionDeploymentRef ?? String(this.#nextDseq++);
  }

  async getStatus(app: AppOutput): Promise<AppRuntimeStatus> {
    return this.#statuses.get(app.id) ?? { state: "pending" };
  }

  async remove(app: AppOutput): Promise<void> {
    this.#removedAppIds.add(app.id);
  }

  serve(appId: string, status: AppRuntimeStatus): void {
    this.#statuses.set(appId, status);
  }

  endBuild(buildRef: string): void {
    this.#endedBuildRefs.add(buildRef);
  }

  makeUnfunded(userId: string): void {
    this.#unfundedUserIds.add(userId);
  }

  makeUnavailable(appId: string): void {
    this.#unavailableAppIds.add(appId);
  }

  runOf(buildId: string): BuildRun | undefined {
    return this.#runs.get(buildId);
  }

  reportTokenOf(buildId: string): string | undefined {
    return this.#runs.get(buildId)?.env.CONSOLE_REPORT_TOKEN;
  }

  releasesOf(appId: string): AppRelease[] {
    return this.#releases.get(appId) ?? [];
  }

  hasStoppedBuild(buildRef: string): boolean {
    return this.#stoppedBuildRefs.has(buildRef);
  }

  hasRemoved(appId: string): boolean {
    return this.#removedAppIds.has(appId);
  }

  #refuseWhenUnfunded(owner: AppOwner): void {
    if (this.#unfundedUserIds.has(owner.userId)) throw createError(402, UNFUNDED_MESSAGE, { errorCode: "insufficient_balance" });
  }

  #refuseWhenUnavailable(app: AppOutput): void {
    if (this.#unavailableAppIds.has(app.id)) throw new Error("The provider refused the lease");
  }
}
