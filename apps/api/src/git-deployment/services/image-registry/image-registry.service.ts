import createError from "http-errors";
import { inject, singleton } from "tsyringe";
import { z } from "zod";

import { type CreateLogger, LOGGER_FACTORY } from "@src/core/providers/logging.provider";
import type { RegistryCredentials } from "@src/git-deployment/lib/build-runner/build-runner";
import { buildRegistryUsernameOf, mintRegistrySecret, pullRegistryUsernameOf } from "@src/git-deployment/lib/registry-secret/registry-secret";
import { appRepositoryOf } from "@src/git-deployment/lib/registry-token/registry-scope";
import { type GitDeploymentConfig, InjectGitDeploymentConfig } from "@src/git-deployment/providers/config.provider";
import { RegistryCredentialRepository } from "@src/git-deployment/repositories/registry-credential/registry-credential.repository";
import { RegistryTokenService } from "@src/git-deployment/services/registry-token/registry-token.service";

const REQUEST_TIMEOUT_MS = 10_000;
export const IMAGE_MEASURE_DEADLINE_MS = 60_000;
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
export const MAX_INDEX_ENTRIES = 16;
export const MAX_IMAGE_LAYERS = 256;
const IMAGE_MANIFEST_TYPES = ["application/vnd.oci.image.manifest.v1+json", "application/vnd.docker.distribution.manifest.v2+json"];
const INDEX_TYPES = ["application/vnd.oci.image.index.v1+json", "application/vnd.docker.distribution.manifest.list.v2+json"];
const MANIFEST_TYPES = [...INDEX_TYPES, ...IMAGE_MANIFEST_TYPES].join(", ");
export const REGISTRY_CALL_DEADLINE_MS = 60_000;
export const TAGS_PAGE_SIZE = 100;
export const MAX_TAG_PAGES = 100;
const MAX_TAG_LIST_BYTES = 1024 * 1024;
const TAG = /^\w[\w.-]{0,127}$/;

const DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const DescriptorSchema = z.object({ digest: DigestSchema });
const ImageManifestSchema = z.object({ config: DescriptorSchema, layers: z.array(DescriptorSchema).min(1).max(MAX_IMAGE_LAYERS) });
const IndexSchema = z.object({ manifests: z.array(DescriptorSchema).min(1).max(MAX_INDEX_ENTRIES) });
const TagListSchema = z.object({ tags: z.array(z.string()).nullish() });

type BuiltImage = { appId: string; buildId: string };
type ParsedManifest = { kind: "image"; blobDigests: string[] } | { kind: "index"; manifestDigests: string[] };
/** Starts without credentials and switches to a token Console signs itself once a registry in token auth mode asks for one. */
type RegistrySession = { authorization: string | undefined; signToken: () => Promise<string | undefined> };
type RegistryRequest = { appId: string; deadline: AbortSignal; session: RegistrySession };
type ManifestRequest = RegistryRequest & { reference: string };

/** `unsupported` is a registry that keeps deletion turned off. */
export type ManifestDeletion = "deleted" | "gone" | "unsupported";

/** `bytes` is what the registry holds for the image as measured blob by blob, and undefined when the registry could not account for every blob. */
export type PushedImage = { reference: string; digest: string; bytes: number | undefined };

/** `credentialId` names the stored credential, and both are absent without token auth. */
export type IssuedPullCredentials = { credentials: RegistryCredentials | undefined; credentialId: string | null };

/** `secretHash` is what the build record keeps of a credential only that build can push with, and null when there is none. */
export type BuildRegistryCredentials = { credentials: RegistryCredentials | undefined; secretHash: string | null };

/** One image repository per App, tagged by build, in the registry Console runs. */
@singleton()
export class ImageRegistryService {
  readonly #logger: ReturnType<CreateLogger>;

  constructor(
    @InjectGitDeploymentConfig() private readonly config: GitDeploymentConfig,
    private readonly registryTokenService: RegistryTokenService,
    private readonly registryCredentialRepository: RegistryCredentialRepository,
    @inject(LOGGER_FACTORY) createLogger: CreateLogger
  ) {
    this.#logger = createLogger({ context: ImageRegistryService.name });
  }

  pushReferenceOf({ appId, buildId }: BuiltImage): string {
    return `${this.#host}/${appRepositoryOf(appId)}:${buildId}`;
  }

  /** A credential that pushes only to the build's own App; none without token auth, which only a local registry that asks for no credentials runs. */
  issueBuildCredentials(buildId: string): BuildRegistryCredentials {
    if (!this.registryTokenService.isConfigured) return { credentials: undefined, secretHash: null };

    const { secret, hash } = mintRegistrySecret();

    return { credentials: { host: this.#host, username: buildRegistryUsernameOf(buildId), password: secret }, secretHash: hash };
  }

  /** A pull-only credential on the App's own repository, stored as a hash, since the secret lives only in the deployment's sealed SDL; none without token auth. */
  async issuePullCredentials(appId: string): Promise<IssuedPullCredentials> {
    if (!this.registryTokenService.isConfigured) return { credentials: undefined, credentialId: null };

    const host = this.#host;
    const { secret, hash } = mintRegistrySecret();
    const { id } = await this.registryCredentialRepository.create({ appId, secretHash: hash });

    return { credentials: { host, username: pullRegistryUsernameOf(id), password: secret }, credentialId: id };
  }

  async revokePullCredentialsOtherThan(appId: string, keptCredentialId: string): Promise<void> {
    await this.registryCredentialRepository.revokeAllOfAppExcept(appId, keptCredentialId);
  }

  async revokePullCredential(credentialId: string): Promise<void> {
    await this.registryCredentialRepository.revoke(credentialId);
  }

  async isPullCredentialActive(credentialId: string): Promise<boolean> {
    const credential = await this.registryCredentialRepository.findById(credentialId);

    return !!credential && !credential.revokedAt;
  }

  get insecureHost(): string | undefined {
    return this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? this.#host : undefined;
  }

  /** Console does not trust what a build reports: the image a deployment runs is the digest the registry itself answers with. */
  async findPushedImage({ appId, buildId }: BuiltImage): Promise<PushedImage | undefined> {
    const session = this.#newSession(() => this.registryTokenService.signConsolePullToken(appId));
    const request = { appId, reference: buildId, deadline: AbortSignal.timeout(IMAGE_MEASURE_DEADLINE_MS), session };
    const response = await this.#requestManifest(request);
    const digest = response.headers.get("docker-content-digest");

    if (response.status === 404) return undefined;
    if (!response.ok || !digest) throw new Error(`The image registry answered with status ${response.status} for build ${buildId}`);

    return { reference: `${this.#host}/${appRepositoryOf(appId)}@${digest}`, digest, bytes: await this.#measure(request, response) };
  }

  /** Holds only tags a registry may name an image by, so any other text the registry answers with never reaches a request path. */
  async listTags(appId: string): Promise<string[]> {
    const request = this.#pruneRequestOf(appId);
    const tags: string[] = [];
    let path: string | undefined = `tags/list?n=${TAGS_PAGE_SIZE}`;

    for (let pagesRead = 0; path; pagesRead++) {
      if (pagesRead === MAX_TAG_PAGES) throw new Error(`The tags of App ${appId} run past ${MAX_TAG_PAGES} pages`);

      const response = await this.#request(path, request, {});

      if (response.status === 404) return tags;
      if (!response.ok) throw new Error(`The image registry answered with status ${response.status} for the tags of App ${appId}`);

      const listed = TagListSchema.parse(JSON.parse(await readBoundedText(response, MAX_TAG_LIST_BYTES)));
      tags.push(...(listed.tags ?? []).filter(tag => TAG.test(tag)));
      path = nextTagsPathOf(appRepositoryOf(appId), response.headers.get("link"));
    }

    return tags;
  }

  async findManifestDigest(appId: string, tag: string): Promise<string | undefined> {
    const response = await this.#request(`manifests/${tag}`, this.#pruneRequestOf(appId), { method: "HEAD", headers: { Accept: MANIFEST_TYPES } });
    const digest = DigestSchema.safeParse(response.headers.get("docker-content-digest"));

    if (response.status === 404) return undefined;
    if (!response.ok || !digest.success)
      throw new Error(`The image registry answered with status ${response.status} and no digest for tag ${tag} of App ${appId}`);

    return digest.data;
  }

  /** Deleting by digest drops every tag that points at it. */
  async deleteManifest(appId: string, digest: string): Promise<ManifestDeletion> {
    const response = await this.#request(`manifests/${DigestSchema.parse(digest)}`, this.#pruneRequestOf(appId), { method: "DELETE" });
    await response.body?.cancel();

    if (response.status === 404) return "gone";
    if (response.status === 405) return "unsupported";
    if (!response.ok) throw new Error(`The image registry answered with status ${response.status} deleting ${digest} of App ${appId}`);

    return "deleted";
  }

  #pruneRequestOf(appId: string): RegistryRequest {
    return {
      appId,
      deadline: AbortSignal.timeout(REGISTRY_CALL_DEADLINE_MS),
      session: this.#newSession(() => this.registryTokenService.signConsolePruneToken(appId))
    };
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

  async #request(path: string, { appId, deadline, session }: RegistryRequest, init: { method?: string; headers?: Record<string, string> }): Promise<Response> {
    const scheme = this.config.GIT_DEPLOYMENTS_REGISTRY_INSECURE ? "http" : "https";
    const send = async () =>
      await fetch(`${scheme}://${this.#host}/v2/${appRepositoryOf(appId)}/${path}`, {
        ...init,
        headers: { ...init.headers, ...(session.authorization && { Authorization: session.authorization }) },
        signal: AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), deadline])
      });
    const response = await send();

    if (response.status !== 401 || session.authorization?.startsWith("Bearer ") || !isBearerChallenge(response)) return response;

    const token = await session.signToken();

    if (!token) return response;

    await response.body?.cancel();
    session.authorization = `Bearer ${token}`;

    return await send();
  }

  #newSession(signToken: RegistrySession["signToken"]): RegistrySession {
    return { authorization: undefined, signToken };
  }

  get #host(): string {
    const host = this.config.GIT_DEPLOYMENTS_REGISTRY_HOST;

    if (!host) throw createError(503, "Git deployments have no image registry in this Console environment", { errorCode: "image_registry_not_configured" });

    return host;
  }
}

/** Only the query of the next page is taken from the registry's link, so the registry can never point Console at another host or repository. */
function nextTagsPathOf(repository: string, link: string | null): string | undefined {
  const target = link?.match(/<([^>]+)>\s*;\s*rel="?next"?/)?.[1];

  if (!target) return undefined;

  const next = new URL(target, "http://registry.invalid");

  if (next.pathname !== `/v2/${repository}/tags/list`) throw new Error(`The image registry linked the next page of tags to ${next.pathname}`);

  return `tags/list${next.search}`;
}

function isBearerChallenge(response: Response): boolean {
  return /^bearer\s/i.test(response.headers.get("www-authenticate") ?? "");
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
