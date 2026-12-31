import type { RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import type { AppOutput } from "@src/git-deployment/repositories/app/app.repository";

export type AppRuntimeStatus = { state: "pending" | "ready" | "gone"; url?: string };

export type BuildState = "alive" | "gone";

export type BuildRun = { buildId: string; builderImage: string; script: string; env: Record<string, string> };

export type AppRelease = { image: string; credentials?: RegistryCredentials };

export type AppOwner = Pick<AppOutput, "userId" | "organizationId" | "projectId">;

/** The runtime cannot take the release yet because an earlier change of the App is still under way; the same release can be offered again shortly. */
export class AppRuntimeBusyError extends Error {}

/** Where builds run and Apps live. Everything else in Git deployments is the same whichever runtime is behind it. */
export interface AppRuntime {
  /** True when a finished build keeps holding compute until `stopBuild`, so the build must idle instead of exiting into a restart. */
  readonly keepsFinishedBuildsAlive: boolean;
  /** Refuses a build the App's owner cannot pay for, so the refusal answers whoever asked for the build rather than failing it seconds later. */
  assertCanStartBuild(owner: AppOwner): Promise<void>;
  startBuild(app: AppOutput, run: BuildRun): Promise<string>;
  stopBuild(app: AppOutput, buildRef: string): Promise<void>;
  /** Gone once whatever ran the build has ended, whoever ended it; a build still being set up counts as alive. */
  getBuildState(app: AppOutput, buildRef: string): Promise<BuildState>;
  /** Creates the production deployment, or moves the existing one to the release in place so its address stays the same. */
  deploy(app: AppOutput, release: AppRelease): Promise<string>;
  /** Refuses a release the App's owner cannot pay for, which only one needing a new deployment can be. */
  assertCanDeploy(app: AppOutput, release: AppRelease): Promise<void>;
  /** Writes a new pull credential into the App's running deployment without changing its image; false when nothing is running to write it into. */
  updatePullCredentials(app: AppOutput, credentials: RegistryCredentials): Promise<boolean>;
  getStatus(app: AppOutput): Promise<AppRuntimeStatus>;
  /** Read from what Console has indexed of the chain alone, so it never waits on a provider or a node; a deployment not indexed yet counts as open. */
  isDeploymentOpen(owner: AppOwner, deploymentRef: string): Promise<boolean>;
  remove(app: AppOutput): Promise<void>;
}
