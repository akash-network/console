import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";

const REQUEST_TIMEOUT_MS = 10_000;
export const IMAGE_MEASURE_DEADLINE_MS = 60_000;
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_INDEX_ENTRIES = 16;
export const MAX_IMAGE_LAYERS = 256;
const IMAGE_MANIFEST_TYPES = ["application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"];
const INDEX_TYPES = ["application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"];
const MANIFEST_TYPES = [...INDEX_TYPES, ...IMAGE_MANIFEST_TYPES].join(", ");

const DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const DescriptorSchema = z.object({ digest: DigestSchema });
const ImageManifestSchema = z.object({ config: DescriptorSchema, layers: z.array(DescriptorSchema).min(1).max(MAX_IMAGE_LAYERS) });
const IndexSchema = z.object({ manifests: z.array(DescriptorSchema).min(1).max(MAX_INDEX_ENTRIES) });

type BuiltImage = { appId: string; buildId: string };
type ParsedManifest = { kind: "image"; blobDigests: string[] } | { kind: "index"; manifestDigests: string[] };
type ManifestRequest = { appId: string; reference: string; deadline: AbortSignal };

/** `bytes` is what the registry holds for the image as measured blob by blob, and undefined when the registry could not account for every blob. */
export type PushedImage = { reference: string; bytes: number | undefined };

/** One image repository per App, tagged by build, in the registry Console runs. */
@singleton()
export class ImageRegistryService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: ImageRegistryService.name });
  }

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
    const deadline = AbortSignal.timeout(IMAGE_MEASURE_DEADLINE_MS);
    const response = await this.#requestManifest({ appId, reference: buildId, deadline });
    const digest = response.headers.get("docker-content-digest");

    if (response.status === 404) return undefined;
    if (!response.ok || !digest) throw new Error(`The image registry answered with status ${response.status} for build ${buildId}`);

    return { reference: `${this.#host}/${repositoryOf(appId)}@${digest}`, bytes: await this.#measure({ appId, reference: buildId, deadline }, response) };
  }

  /** The manifests come from whatever the build pushed, so every bound here holds against a hostile one and any doubt leaves the size unknown. */
  async #measure(request: ManifestRequest, root: Response): Promise<number | undefined> {
    try {
      const blobDigests = await this.#blobDigestsOf(request, await parseManifestResponse(root));
      let bytes = 0;

      for (const digest of blobDigests) {
        bytes += await this.#blobBytes({ ...request, reference: digest });
      }

      return bytes;
    } catch (error) {
      this.#logger.warn({ event: "IMAGE_SIZE_UNKNOWN", appId: request.appId, reference: request.reference, error });
      return undefined;
    }
  }

  /** An index stands for one image per platform, and the registry stores every one of them, though a blob they share only once. */
  async #blobDigestsOf(request: ManifestRequest, manifest: ParsedManifest): Promise<Set<string>> {
    if (manifest.kind === "image") return new Set(manifest.blobDigests);

    const blobDigests = new Set<string>();

    for (const digest of new Set(manifest.manifestDigests)) {
      const child = await parseManifestResponse(await this.#requestManifest({ ...request, reference: digest }));

      if (child.kind !== "image") throw new Error(`The index of ${request.reference} names another index`);

      child.blobDigests.forEach(blobDigest => blobDigests.add(blobDigest));
    }

    return blobDigests;
  }

  async #blobBytes(request: ManifestRequest): Promise<number> {
    const response = await this.#request(`blobs/${request.reference}`, request, { method: "HEAD" });
    const length = response.headers.get("content-length");

    if (!response.ok || !/^\d+$/.test(length ?? "")) {
      throw new Error(`The image registry answered with status ${response.status} and no size for blob ${request.reference}`);
    }

    return Number(length);
  }

  async #requestManifest(request: ManifestRequest): Promise<Response> {
    return await this.#request(`manifests/${request.reference}`, request, { headers: { Accept: MANIFEST_TYPES } });
  }

  async #request(path: string, { appId, deadline }: ManifestRequest, init: { method?: string; headers?: Record<string, string> }): Promise<Response> {
    const scheme = this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? "http" : "https";
    const credentials = this.credentials;

    return await fetch(`${scheme}://${this.#host}/v2/${repositoryOf(appId)}/${path}`, {
      ...init,
      headers: {
        ...init.headers,
        ...(credentials && { Authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString("base64")}` })
      },
      signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), deadline])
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

async function parseManifestResponse(response: Response): Promise<ParsedManifest> {
  if (!response.ok) throw new Error(`The image registry answered with status ${response.status} for a manifest`);

  const mediaType = (response.headers.get("content-type") ?? "").split(";")[0];
  const body = JSON.parse(await readBoundedText(response, MAX_MANIFEST_BYTES));

  if (IMAGE_MANIFEST_TYPES.includes(mediaType)) {
    const { config, layers } = ImageManifestSchema.parse(body);

    return { kind: "image", blobDigests: [config.digest, ...layers.map(({ digest }) => digest)] };
  }

  if (INDEX_TYPES.includes(mediaType)) return { kind: "index", manifestDigests: IndexSchema.parse(body).manifests.map(({ digest }) => digest) };

  throw new Error(`The image registry answered with a manifest of unsupported type "${mediaType}"`);
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  if (!reader) return "";

  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    bytesRead += chunk.value.byteLength;

    if (bytesRead > maxBytes) {
      await reader.cancel();
      throw new Error(`The manifest is larger than ${maxBytes} bytes`);
    }

    chunks.push(chunk.value);
  }

  return Buffer.concat(chunks).toString("utf8");
}
