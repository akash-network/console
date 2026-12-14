import createError from "http-errors";
import { singleton } from "tsyringe";
import { z } from "zod";

import type { RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

const REQUEST_TIMEOUT_MS = 10_000;
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json"
].join(", ");

const BlobSchema = z.object({ size: z.number().int().nonnegative() });
const ManifestSchema = z.object({
  config: BlobSchema.optional(),
  layers: z.array(BlobSchema).optional(),
  manifests: z.array(z.object({ digest: z.string().regex(/^[a-z0-9]+:[a-f0-9]+$/) })).optional()
});

type Manifest = z.infer<typeof ManifestSchema>;
type BuiltImage = { appId: string; buildId: string };

/** `bytes` is what the registry stores for the image: its layers as pushed, compressed, and its config. */
export type PushedImage = { reference: string; bytes: number };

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
  async findPushedImage({ appId, buildId }: BuiltImage): Promise<PushedImage | undefined> {
    const response = await this.#requestManifest(appId, buildId);
    const digest = response.headers.get("docker-content-digest");

    if (response.status === 404) return undefined;
    if (!response.ok || !digest) throw new Error(`The image registry answered with status ${response.status} for build ${buildId}`);

    const manifest = ManifestSchema.parse(await response.json());

    return { reference: `${this.#host}/${repositoryOf(appId)}@${digest}`, bytes: await this.#storedBytesOf(appId, manifest) };
  }

  /** An index stands for one image per platform, and the registry stores every one of them. */
  async #storedBytesOf(appId: string, manifest: Manifest): Promise<number> {
    let bytes = (manifest.config?.size ?? 0) + sumOf(manifest.layers?.map(({ size }) => size) ?? []);

    for (const { digest } of manifest.manifests ?? []) {
      bytes += await this.#storedBytesOf(appId, await this.#readManifest(appId, digest));
    }

    return bytes;
  }

  async #readManifest(appId: string, digest: string): Promise<Manifest> {
    const response = await this.#requestManifest(appId, digest);

    if (!response.ok) throw new Error(`The image registry answered with status ${response.status} for manifest ${digest}`);

    return ManifestSchema.parse(await response.json());
  }

  async #requestManifest(appId: string, reference: string): Promise<Response> {
    const scheme = this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? "http" : "https";
    const credentials = this.credentials;

    return await fetch(`${scheme}://${this.#host}/v2/${repositoryOf(appId)}/manifests/${reference}`, {
      headers: {
        Accept: MANIFEST_TYPES,
        ...(credentials && { Authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}` })
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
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

function sumOf(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
