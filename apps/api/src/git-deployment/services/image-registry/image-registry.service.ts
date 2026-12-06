import createError from "http-errors";
import { singleton } from "tsyringe";

import type { RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

const REQUEST_TIMEOUT_MS = 10_000;
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

type BuiltImage = { appId: string; buildId: string };

/** One image repository per App, tagged by build, in the registry Console runs. */
@singleton()
export class ImageRegistryService {
  constructor(@InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig) {}

  pushReferenceOf({ appId, buildId }: BuiltImage): string {
    return `${this.#host}/${repositoryOf(appId)}:${buildId}`;
  }

  /** One credential for pushing and pulling until each App gets its own (CON-2017). */
  get credentials(): RegistryCredentials | undefined {
    const { GIT_DEPLOYMENTS_REGISTRY_USERNAME: username, GIT_DEPLOYMENTS_REGISTRY_PASSWORD: password } = this.config;

    return username && password ? { host: this.#host, username, password } : undefined;
  }

  get insecureHost(): string | undefined {
    return this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? this.#host : undefined;
  }

  /** Console does not trust what a build reports: the image a deployment runs is the digest the registry itself answers with. */
  async findPushedImage({ appId, buildId }: BuiltImage): Promise<string | undefined> {
    const scheme = this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? "http" : "https";
    const credentials = this.credentials;
    const response = await fetch(`${scheme}://${this.#host}/v2/${repositoryOf(appId)}/manifests/${buildId}`, {
      method: "HEAD",
      headers: {
        Accept: MANIFEST_TYPES,
        ...(credentials && { Authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}` })
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const digest = response.headers.get("docker-content-digest");

    if (response.status === 404) return undefined;
    if (!response.ok || !digest) throw new Error(`The image registry answered with status ${response.status} for build ${buildId}`);

    return `${this.#host}/${repositoryOf(appId)}@${digest}`;
  }

  get #host(): string {
    const host = this.config.GIT_DEPLOYMENTS_REGISTRY_HOST;

    if (!host) throw createError(503, "Git deployments have no image registry in this Console environment", { errorCode: "image_registry_not_configured" });

    return host;
  }
}

function repositoryOf(appId: string): string {
  return `apps/${appId}`;
}
